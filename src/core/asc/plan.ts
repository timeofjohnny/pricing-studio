import type { AppDocument } from "../domain/schema";
import { emptyPlan, type PushPlan } from "./contract";

export { emptyPlan, isCategorySafe } from "./contract";
export type { PlanOp, PlanOpKind, PushPlan } from "./contract";
import { ascGetAll } from "./client";
import { findGroupByName, findSubscription } from "./lookups";

/**
 * Dry-run: describe what a push would do, without writing anything.
 *
 * The plan drives the confirmation screen, where each category can be toggled.
 * Categories whose plan contains a deletion or a blocked change default to off,
 * so destructive work is always an explicit opt-in.
 */

export async function buildPushPlan(document: AppDocument): Promise<PushPlan> {
  if (!document.ascAppId) {
    throw new Error("This app has no App Store Connect app id — set it in App settings first.");
  }

  const plan = emptyPlan();
  const productsById = new Map(document.products.map((p) => [p.productId, p]));
  const groupedProductIds = new Set(document.subscriptionGroups.flatMap((g) => g.productIds));

  for (const group of document.subscriptionGroups) {
    plan.products.ops.push({
      kind: "ensure",
      target: `group "${group.referenceName}"`,
      detail: "created if missing, renamed if changed",
    });

    const localeCount = Object.keys(group.localizations).length;
    if (localeCount > 0) {
      plan["group-localizations"].ops.push({
        kind: "update",
        target: group.referenceName,
        detail: `${localeCount} locale(s)`,
      });
    }

    for (const productId of group.productIds) {
      const product = productsById.get(productId);
      if (!product) continue;

      plan.products.ops.push({
        kind: "ensure",
        target: productId,
        detail: `subscription · ${product.subscriptionPeriod ?? "?"}`,
      });

      const productLocales = Object.keys(product.localizations).length;
      if (productLocales > 0) {
        plan["product-localizations"].ops.push({
          kind: "update",
          target: productId,
          detail: `${productLocales} locale(s)`,
        });
      }

      plan.availability.ops.push({
        kind: "update",
        target: productId,
        detail: "all territories",
      });

      const overrides = Object.keys(product.priceOverrides).length;
      plan.pricing.ops.push({
        kind: "update",
        target: productId,
        detail: `$${product.basePriceUsd} base · ${overrides} manual override(s)`,
      });

      if (product.introOffer || Object.keys(product.introOfferOverrides).length > 0) {
        const overrideCount = Object.keys(product.introOfferOverrides).length;
        const base = product.introOffer
          ? `${product.introOffer.mode}/${product.introOffer.duration}`
          : "no default";
        plan["intro-offers"].ops.push({
          kind: "update",
          target: productId,
          detail: `${base} + ${overrideCount} per-territory override(s)`,
        });
      }

      await planPromotionalOffers(plan, document, group.referenceName, productId, product);

      if (product.reviewScreenshot ?? document.reviewScreenshot) {
        plan.screenshots.ops.push({
          kind: "update",
          target: productId,
          detail: "uploaded when the checksum differs",
        });
      }
    }
  }

  for (const product of document.products) {
    if (groupedProductIds.has(product.productId)) continue;

    // Apple creates a subscription inside a group and nowhere else, so one that
    // belongs to no group cannot be pushed. It used to fall through both loops
    // and appear in neither the plan nor the log.
    if (product.kind === "subscription") {
      plan.products.ops.push({
        kind: "blocked",
        target: product.productId,
        detail: "not in a subscription group — Apple cannot create it",
      });
      continue;
    }

    plan.products.ops.push({
      kind: "ensure",
      target: product.productId,
      detail: product.kind,
    });
    const localeCount = Object.keys(product.localizations).length;
    if (localeCount > 0) {
      plan["product-localizations"].ops.push({
        kind: "update",
        target: product.productId,
        detail: `${localeCount} locale(s)`,
      });
    }
    plan.availability.ops.push({
      kind: "update",
      target: product.productId,
      detail: "all territories",
    });
    plan.pricing.ops.push({
      kind: "update",
      target: product.productId,
      detail: `$${product.basePriceUsd} base · ${Object.keys(product.priceOverrides).length} manual override(s)`,
    });
    if (product.reviewScreenshot ?? document.reviewScreenshot) {
      plan.screenshots.ops.push({
        kind: "update",
        target: product.productId,
        detail: "uploaded when the checksum differs",
      });
    }
  }

  return plan;
}

/**
 * Promotional offers are always read back from Apple, even when the document
 * carries none: an offer that exists only upstream is worth surfacing, since a
 * push would either delete it or silently leave it in place.
 */
async function planPromotionalOffers(
  plan: PushPlan,
  document: AppDocument,
  groupName: string,
  productId: string,
  product: AppDocument["products"][number],
): Promise<void> {
  try {
    const group = document.subscriptionGroups.find((g) => g.referenceName === groupName);
    const groupId = group?.appleId ?? (await findGroupByName(document.ascAppId, groupName))?.id;
    if (!groupId) return;
    const subscription = await findSubscription(groupId, productId);
    if (!subscription) return;

    const response = await ascGetAll<{ offerCode?: string; offerMode?: string }>(
      `/v1/subscriptions/${subscription.id}/promotionalOffers`,
      { limit: 200 },
    );
    const existingByCode = new Map(
      response.data.flatMap((entry) =>
        entry.attributes?.offerCode ? ([[entry.attributes.offerCode, entry]] as const) : [],
      ),
    );

    // An absent key means "do not touch promotional offers at all".
    const untracked = product.promotionalOffers === undefined;
    const desired = product.promotionalOffers ?? [];

    for (const offer of desired) {
      const existing = existingByCode.get(offer.code);
      if (!existing) {
        plan["promo-offers"].ops.push({
          kind: "create",
          target: `${productId} / ${offer.code}`,
          detail: `${offer.mode} ${offer.duration} × ${offer.periods}`,
        });
        continue;
      }
      const attributes = (existing.attributes ?? {}) as Record<string, unknown>;
      const immutableChanged =
        attributes.name !== offer.name ||
        attributes.duration !== offer.duration ||
        (attributes.numberOfPeriods ?? 1) !== offer.periods ||
        attributes.offerMode !== offer.mode;
      plan["promo-offers"].ops.push(
        immutableChanged
          ? {
              kind: "blocked",
              target: `${productId} / ${offer.code}`,
              detail:
                "name, mode, duration and periods are immutable once pushed — use a new offer code",
            }
          : { kind: "update", target: `${productId} / ${offer.code}`, detail: "replace prices" },
      );
    }

    for (const [code, existing] of existingByCode) {
      if (desired.some((offer) => offer.code === code)) continue;
      plan["promo-offers"].ops.push(
        untracked
          ? {
              kind: "info",
              target: `${productId} / ${code}`,
              detail: "exists only in App Store Connect — pull to manage it here",
            }
          : {
              kind: "delete",
              target: `${productId} / ${code}`,
              detail: `${(existing.attributes as { offerMode?: string } | undefined)?.offerMode ?? ""} would be removed`,
            },
      );
    }
  } catch {
    // The plan is advisory; a lookup failure must not block the push screen.
  }
}
