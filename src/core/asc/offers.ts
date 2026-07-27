/**
 * Introductory and promotional offers.
 *
 * The two look similar and behave nothing alike. Apple keys introductory offers
 * by territory and offers no PATCH, so a changed tuple is delete + create.
 * Promotional offers are keyed by an offer code it reserves permanently — even
 * after deletion — so a changed name or duration is refused here rather than
 * failing halfway through a push.
 */

import type { IntroOffer, PromotionalOffer } from "../domain/schema";
import { AscApiError, ascDelete, ascGetAll, ascPatch, ascPost, relationshipId } from "./client";
import { errorMessage, runBatch } from "./concurrency";
import { findPricePoint } from "./pricing-writes";

/* Introductory offers                                                         */
/* -------------------------------------------------------------------------- */

export interface IntroSyncResult {
  readonly created: number;
  readonly deleted: number;
  readonly unchanged: number;
  /** Offers upstream the studio does not model and therefore left in place. */
  readonly skipped: number;
  /** Things the user should know that are not per-territory failures. */
  readonly notes: string[];
  readonly failures: Array<{ territory: string; error: string }>;
}

/**
 * Reconcile introductory offers.
 *
 * Apple stores one record per (subscription, territory) and offers no PATCH for
 * mode/duration/periods, so a changed tuple becomes delete + create.
 */
export async function syncIntroOffers(
  subscriptionId: string,
  desired: ReadonlyMap<string, IntroOffer | null>,
): Promise<IntroSyncResult> {
  const response = await ascGetAll<{
    offerMode?: string;
    duration?: string;
    numberOfPeriods?: number;
    endDate?: string | null;
  }>(`/v1/subscriptions/${subscriptionId}/introductoryOffers`, {
    include: "territory,subscriptionPricePoint",
    limit: 200,
  });

  interface Existing {
    id: string;
    mode: string;
    duration: string;
    periods: number;
    endDate: string | null;
    pricePointId: string | null;
  }
  const existingByTerritory = new Map<string, Existing>();
  for (const entry of response.data) {
    const territory = relationshipId(entry, "territory");
    if (!territory) continue;
    existingByTerritory.set(territory, {
      id: entry.id,
      mode: entry.attributes?.offerMode ?? "",
      duration: entry.attributes?.duration ?? "",
      periods: entry.attributes?.numberOfPeriods ?? 1,
      endDate: entry.attributes?.endDate ?? null,
      pricePointId: relationshipId(entry, "subscriptionPricePoint") ?? null,
    });
  }

  // Paid intro offers need a price point per territory. Most catalogs use one
  // universal intro price, so resolving USA once and reading its equalization
  // map covers every territory in two calls.
  const pricePointsByUsd = new Map<number, Map<string, string>>();
  const distinctPrices = new Set<number>();
  for (const offer of desired.values()) {
    if (offer && offer.mode !== "FREE_TRIAL" && offer.priceUsd) distinctPrices.add(offer.priceUsd);
  }
  for (const usd of distinctPrices) {
    const usaPoint = await findPricePoint(`/v1/subscriptions/${subscriptionId}/pricePoints`, "USA", usd);
    if (!usaPoint) throw new Error(`no USA price point near $${usd} for the introductory offer`);
    const equalizations = await ascGetAll(
      `/v1/subscriptionPricePoints/${usaPoint.id}/equalizations`,
      { include: "territory", limit: 200 },
    );
    const map = new Map<string, string>([["USA", usaPoint.id]]);
    for (const entry of equalizations.data) {
      const territory = relationshipId(entry, "territory");
      if (territory) map.set(territory, entry.id);
    }
    pricePointsByUsd.set(usd, map);
  }

  const pricePointFor = (territory: string, offer: IntroOffer): string | null => {
    if (offer.mode === "FREE_TRIAL" || !offer.priceUsd) return null;
    return pricePointsByUsd.get(offer.priceUsd)?.get(territory) ?? null;
  };

  const toDelete: Array<{ id: string; territory: string }> = [];
  const toCreate: Array<{ territory: string; offer: IntroOffer; pricePointId: string | null }> = [];
  const failures: Array<{ territory: string; error: string }> = [];
  const notes: string[] = [];
  const replacedTimeLimited: string[] = [];
  let unchanged = 0;
  let skipped = 0;

  for (const [territory, offer] of desired) {
    const existing = existingByTerritory.get(territory);
    if (!offer && !existing) continue;

    if (!offer) {
      // A time-limited offer is outside the studio's model — the pull drops it
      // rather than storing it, so "the document has no offer here" is not
      // evidence that Apple should have none either. Deleting it would destroy
      // a campaign the studio cannot even describe, and the push plan has
      // nothing to show for it, so it stays.
      if (existing!.endDate) {
        skipped += 1;
        continue;
      }
      toDelete.push({ id: existing!.id, territory });
      continue;
    }

    // Apple has no PATCH for an introductory offer, so a change is delete then
    // create. That makes an unresolvable price point destructive: the delete
    // would succeed and the create would fail, leaving the territory with no
    // offer at all. Establish the price point first and leave Apple untouched
    // when it cannot be found.
    const pricePointId = pricePointFor(territory, offer);
    if (offer.mode !== "FREE_TRIAL" && pricePointId === null) {
      failures.push({
        territory,
        error: `no price point near $${offer.priceUsd ?? 0} — the existing offer was left as it is`,
      });
      continue;
    }

    if (!existing) {
      toCreate.push({ territory, offer, pricePointId });
      continue;
    }

    const samePricePoint = offer.mode === "FREE_TRIAL" || pricePointId === existing.pricePointId;
    const sameTuple =
      existing.mode === offer.mode &&
      existing.duration === offer.duration &&
      existing.periods === offer.periods;
    if (sameTuple && samePricePoint && !existing.endDate) {
      unchanged += 1;
      continue;
    }
    if (existing.endDate) replacedTimeLimited.push(territory);
    toDelete.push({ id: existing.id, territory });
    toCreate.push({ territory, offer, pricePointId });
  }

  if (skipped > 0) {
    notes.push(
      `${skipped} territor${skipped === 1 ? "y keeps a" : "ies keep a"} time-limited introductory ` +
        `offer that the studio does not model — left untouched`,
    );
  }
  if (replacedTimeLimited.length > 0) {
    notes.push(
      `replaced a time-limited introductory offer with an always-on one in ` +
        `${replacedTimeLimited.slice(0, 5).join(", ")}` +
        `${replacedTimeLimited.length > 5 ? ` and ${replacedTimeLimited.length - 5} more` : ""}`,
    );
  }

  /** A second delete of the same offer is a 404, which means it is already gone. */
  const deleteOne = async (entry: { id: string; territory: string }): Promise<string> => {
    try {
      await ascDelete(`/v1/subscriptionIntroductoryOffers/${entry.id}`);
    } catch (error) {
      if (!(error instanceof AscApiError) || error.status !== 404) throw error;
    }
    return entry.territory;
  };

  let deleted = 0;
  if (toDelete.length > 0) {
    let bulkDone = false;
    if (toDelete.length > 5) {
      try {
        // The bulk relationship endpoint expects the fully-qualified resource
        // type; the short form documented by Apple is rejected with 409.
        await ascDelete(`/v1/subscriptions/${subscriptionId}/relationships/introductoryOffers`, {
          data: toDelete.map((entry) => ({ type: "subscriptionIntroductoryOffers", id: entry.id })),
        });
        bulkDone = true;
        deleted = toDelete.length;
      } catch (error) {
        // One rejected entry fails the whole batch, and the batch reports no
        // detail about which. Fall through to the per-offer path, which names
        // every territory that actually failed.
        notes.push(`bulk delete failed (${errorMessage(error)}) — retried one at a time`);
      }
    }
    if (!bulkDone) {
      const result = await runBatch(toDelete, deleteOne, (entry) => entry.territory);
      deleted = result.results.length;
      failures.push(...result.failures.map((f) => ({ territory: f.label, error: f.error })));
    }
  }

  // A territory whose delete failed still holds its old offer, so re-creating it
  // is refused by Apple. Attempting it anyway would report a confusing conflict
  // on top of the delete failure that already explains the problem.
  const failedTerritories = new Set(failures.map((failure) => failure.territory));

  const creatable = toCreate.filter((entry) => !failedTerritories.has(entry.territory));

  let created = 0;
  if (creatable.length > 0) {
    const result = await runBatch(
      creatable,
      async ({ territory, offer, pricePointId }) => {
        const relationships: Record<string, unknown> = {
          subscription: { data: { type: "subscriptions", id: subscriptionId } },
          territory: { data: { type: "territories", id: territory } },
        };
        if (offer.mode !== "FREE_TRIAL") {
          if (!pricePointId) throw new Error(`${offer.mode} requires priceUsd on the offer`);
          relationships.subscriptionPricePoint = {
            data: { type: "subscriptionPricePoints", id: pricePointId },
          };
        }
        await ascPost("/v1/subscriptionIntroductoryOffers", {
          data: {
            type: "subscriptionIntroductoryOffers",
            attributes: {
              offerMode: offer.mode,
              duration: offer.duration,
              numberOfPeriods: offer.periods,
            },
            relationships,
          },
        });
        return territory;
      },
      (entry) => entry.territory,
    );
    created = result.results.length;
    failures.push(...result.failures.map((f) => ({ territory: f.label, error: f.error })));
  }

  return { created, deleted, unchanged, skipped, notes, failures };
}

/* -------------------------------------------------------------------------- */
/* Promotional offers                                                          */
/* -------------------------------------------------------------------------- */

export interface PromoSyncResult {
  readonly created: number;
  readonly repriced: number;
  readonly deleted: number;
  readonly unchanged: number;
  /** Offers that could not be written, with the reason. */
  readonly notes: string[];
  readonly blocked: Array<{ code: string; reasons: string[] }>;
}

export class ImmutablePromoError extends Error {
  readonly conflicts: Array<{ code: string; reasons: string[] }>;

  constructor(conflicts: Array<{ code: string; reasons: string[] }>) {
    const detail = conflicts.map((c) => `${c.code} (${c.reasons.join(", ")})`).join("; ");
    super(
      `Promotional offers need immutable attributes changed: ${detail}. ` +
        `Apple permanently reserves an offer code and name after deletion, so these cannot be recreated. ` +
        `Give the offer a new code instead.`,
    );
    this.name = "ImmutablePromoError";
    this.conflicts = conflicts;
  }
}

/**
 * Reconcile promotional offers for one subscription.
 *
 * Passing `null` leaves them untouched; passing an empty array deletes every
 * offer upstream. Apple rejects PATCH of name/mode/duration/periods with 409, so
 * a change to any of those is reported rather than silently recreated — the code
 * and name stay reserved forever after a delete.
 */
export async function syncPromotionalOffers(
  subscriptionId: string,
  desired: readonly PromotionalOffer[] | null,
  priceTargets: ReadonlyMap<string, ReadonlyMap<string, number>>,
): Promise<PromoSyncResult | null> {
  if (desired === null) return null;

  const response = await ascGetAll<{
    offerCode?: string;
    name?: string;
    duration?: string;
    numberOfPeriods?: number;
    offerMode?: string;
  }>(`/v1/subscriptions/${subscriptionId}/promotionalOffers`, { limit: 200 });

  const existingByCode = new Map(
    response.data.flatMap((entry) => {
      const code = entry.attributes?.offerCode;
      return code
        ? ([
            [
              code,
              {
                id: entry.id,
                name: entry.attributes?.name ?? "",
                duration: entry.attributes?.duration ?? "",
                periods: entry.attributes?.numberOfPeriods ?? 1,
                mode: entry.attributes?.offerMode ?? "",
              },
            ],
          ] as const)
        : [];
    }),
  );

  const desiredByCode = new Map(desired.map((offer) => [offer.code, offer]));

  /** What Apple currently charges for an offer, by territory. */
  const readOfferPrices = async (offerId: string): Promise<Map<string, number>> => {
    const response = await ascGetAll(`/v1/subscriptionPromotionalOffers/${offerId}/prices`, {
      include: "subscriptionPricePoint,territory",
      limit: 200,
    });
    const pricePoints = new Map<string, number>();
    for (const item of response.included) {
      if (item.type !== "subscriptionPricePoints") continue;
      const value = Number.parseFloat(
        (item.attributes as { customerPrice?: string })?.customerPrice ?? "",
      );
      if (Number.isFinite(value)) pricePoints.set(item.id, value);
    }
    const byTerritory = new Map<string, number>();
    for (const price of response.data) {
      const territory = relationshipId(price, "territory");
      const pricePointId = relationshipId(price, "subscriptionPricePoint");
      const amount = pricePointId ? pricePoints.get(pricePointId) : undefined;
      if (territory && amount !== undefined) byTerritory.set(territory, amount);
    }
    return byTerritory;
  };

  /**
   * Every wanted territory already at the wanted price.
   *
   * Territories Apple has but the document does not are ignored: a PATCH only
   * ever adds or repoints the prices it is given, and re-pricing on their
   * account would repeat on every push without ever removing them.
   */
  const alreadyPriced = (current: Map<string, number>, wanted: ReadonlyMap<string, number>) => {
    for (const [territory, amount] of wanted) {
      const existing = current.get(territory);
      if (existing === undefined || Math.abs(existing - amount) > 0.005) return false;
    }
    return true;
  };

  const toCreate: PromotionalOffer[] = [];
  const toReprice: Array<{ id: string; offer: PromotionalOffer }> = [];
  const blocked: Array<{ code: string; reasons: string[] }> = [];
  let unchanged = 0;

  for (const [code, offer] of desiredByCode) {
    const existing = existingByCode.get(code);
    if (!existing) {
      toCreate.push(offer);
      continue;
    }
    const reasons: string[] = [];
    if (existing.name !== offer.name) reasons.push(`name "${existing.name}" → "${offer.name}"`);
    if (existing.mode !== offer.mode) reasons.push(`mode ${existing.mode} → ${offer.mode}`);
    if (existing.duration !== offer.duration) {
      reasons.push(`duration ${existing.duration} → ${offer.duration}`);
    }
    if (existing.periods !== offer.periods) {
      reasons.push(`periods ${existing.periods} → ${offer.periods}`);
    }
    if (reasons.length > 0) {
      blocked.push({ code, reasons });
      continue;
    }
    // Re-pricing costs one price-point lookup per territory plus a PATCH, so an
    // unchanged offer is worth one read to detect. Without it a push that
    // changes nothing still rewrote every offer, and reported having done so.
    const targets = priceTargets.get(code);
    if (!targets || targets.size === 0) {
      unchanged += 1;
      continue;
    }
    if (alreadyPriced(await readOfferPrices(existing.id), targets)) {
      unchanged += 1;
      continue;
    }
    toReprice.push({ id: existing.id, offer });
  }

  const toDelete = [...existingByCode.entries()]
    .filter(([code]) => !desiredByCode.has(code))
    .map(([code, existing]) => ({ code, id: existing.id }));

  if (blocked.length > 0) throw new ImmutablePromoError(blocked);

  const notes: string[] = [];

  let deleted = 0;
  for (const entry of toDelete) {
    await ascDelete(`/v1/subscriptionPromotionalOffers/${entry.id}`);
    deleted += 1;
  }

  const buildPrices = async (offer: PromotionalOffer) => {
    const targets = priceTargets.get(offer.code) ?? new Map<string, number>();
    const resolved = await runBatch(
      [...targets.entries()],
      async ([territory, amount]) => {
        const point = await findPricePoint(
          `/v1/subscriptions/${subscriptionId}/pricePoints`,
          territory,
          amount,
        );
        return point ? { territory, pricePointId: point.id } : null;
      },
      ([territory]) => territory,
    );

    const included = resolved.results.map((entry, index) => ({
      type: "subscriptionPromotionalOfferPrices",
      id: `\${price${index}}`,
      relationships: {
        subscriptionPricePoint: {
          data: { type: "subscriptionPricePoints", id: entry.pricePointId },
        },
        territory: { data: { type: "territories", id: entry.territory } },
      },
    }));
    return {
      included,
      refs: included.map((entry) => ({ type: "subscriptionPromotionalOfferPrices", id: entry.id })),
    };
  };

  let created = 0;
  for (const offer of toCreate) {
    const { included, refs } = await buildPrices(offer);
    if (refs.length === 0) {
      notes.push(`${offer.code} was not created — no territory resolved to a price point`);
      continue;
    }
    await ascPost("/v1/subscriptionPromotionalOffers", {
      data: {
        type: "subscriptionPromotionalOffers",
        attributes: {
          name: offer.name,
          offerCode: offer.code,
          duration: offer.duration,
          numberOfPeriods: offer.periods,
          offerMode: offer.mode,
        },
        relationships: {
          subscription: { data: { type: "subscriptions", id: subscriptionId } },
          prices: { data: refs },
        },
      },
      included,
    });
    created += 1;
  }

  let repriced = 0;
  for (const { id, offer } of toReprice) {
    const { included, refs } = await buildPrices(offer);
    if (refs.length === 0) {
      notes.push(`${offer.code} was not repriced — no territory resolved to a price point`);
      continue;
    }
    await ascPatch(`/v1/subscriptionPromotionalOffers/${id}`, {
      data: {
        type: "subscriptionPromotionalOffers",
        id,
        relationships: { prices: { data: refs } },
      },
      included,
    });
    repriced += 1;
  }

  return { created, repriced, deleted, unchanged, notes, blocked };
}

/* -------------------------------------------------------------------------- */
