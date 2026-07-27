import {
  appDocumentSchema,
  type AppDocument,
  type Product,
  type PromotionalOffer,
  type SubscriptionGroup,
} from "../domain/schema";
import { getTerritory, TERRITORIES } from "../domain/territory";
import { normalizeAmount, resolvePrice, type PricingContext } from "../pricing/resolve";
import type { AscPrice, AscProduct, AscSnapshot } from "./pull";

/**
 * Fold an App Store Connect snapshot into a studio document.
 *
 * Apple stores one absolute price per (product, territory). The studio stores a
 * coefficient per territory plus explicit exceptions. Converting between the two
 * means asking: what single coefficient best explains this territory's prices
 * across the whole catalog? We take the median of the per-product ratios, which
 * is robust to one product being priced out of line (Apple's auto-equalization
 * routinely gives a lifetime IAP a different local ratio than a subscription).
 * Anything the coefficient cannot reproduce is kept as an override, so a pull
 * followed by a push is a no-op.
 */

export interface MergeOptions {
  readonly pricing: PricingContext;
  /** Keep the existing coefficient for territories Apple has no price for. */
  readonly previous?: AppDocument | null;
}

export interface MergeResult {
  readonly document: AppDocument;
  readonly derivedCoefficients: number;
  readonly overridesKept: number;
}

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const middle = sorted.length / 2;
  return sorted.length % 2 === 1
    ? sorted[(sorted.length - 1) / 2]!
    : (sorted[middle - 1]! + sorted[middle]!) / 2;
}

function deriveCoefficients(
  snapshot: AscSnapshot,
  ctx: PricingContext,
  previous: AppDocument | null | undefined,
): Record<string, number> {
  const ratios = new Map<string, number[]>();

  for (const product of snapshot.products) {
    if (!(product.basePriceUsd > 0)) continue;
    for (const [territoryCode, price] of Object.entries(product.prices)) {
      const territory = getTerritory(territoryCode);
      if (!territory || !(price.amount > 0)) continue;
      const usdEquivalent = ctx.fx.toUsd(price.amount, territory.currency);
      const ratio = usdEquivalent / product.basePriceUsd;
      if (!Number.isFinite(ratio) || ratio <= 0) continue;
      const bucket = ratios.get(territoryCode);
      if (bucket) bucket.push(ratio);
      else ratios.set(territoryCode, [ratio]);
    }
  }

  const coefficients: Record<string, number> = { ...(previous?.pricing.coefficients ?? {}) };
  for (const [territoryCode, values] of ratios) {
    coefficients[territoryCode] = Number(median(values).toFixed(3));
  }
  return coefficients;
}

/** Keep only the prices the coefficient formula cannot reproduce. */
function overridesFromAsc(
  prices: Record<string, AscPrice>,
  basePriceUsd: number,
  coefficients: Record<string, number>,
  ctx: PricingContext,
): Record<string, number> {
  const overrides: Record<string, number> = {};
  for (const [territoryCode, price] of Object.entries(prices)) {
    const territory = getTerritory(territoryCode);
    if (!territory || !(price.amount > 0)) continue;
    const coefficient = coefficients[territoryCode];
    if (coefficient === undefined) {
      overrides[territoryCode] = normalizeAmount(price.amount, territory.currency);
      continue;
    }
    const computed = resolvePrice({ basePriceUsd, priceOverrides: {} }, territory, coefficient, ctx);
    if (Math.abs(computed.amount - price.amount) > 0.005) {
      overrides[territoryCode] = normalizeAmount(price.amount, territory.currency);
    }
  }
  return overrides;
}

function mergePromotionalOffers(
  ascProduct: AscProduct,
  coefficients: Record<string, number>,
  ctx: PricingContext,
): PromotionalOffer[] {
  return ascProduct.promotionalOffers.map((offer) => {
    const basePriceUsd = offer.basePriceUsd > 0 ? offer.basePriceUsd : 0.99;
    return {
      code: offer.code,
      name: offer.name,
      mode: offer.mode,
      duration: offer.duration,
      periods: offer.periods,
      basePriceUsd,
      priceOverrides: overridesFromAsc(offer.prices, basePriceUsd, coefficients, ctx),
      appleId: offer.appleId,
    };
  });
}

export function mergeSnapshotIntoDocument(
  base: AppDocument,
  snapshot: AscSnapshot,
  options: MergeOptions,
): MergeResult {
  const ctx = options.pricing;
  const coefficients = deriveCoefficients(snapshot, ctx, options.previous ?? base);

  const previousProducts = new Map(base.products.map((p) => [p.productId, p]));
  let overridesKept = 0;

  const products: Product[] = snapshot.products.map((ascProduct) => {
    const previous = previousProducts.get(ascProduct.productId);
    const basePriceUsd =
      ascProduct.basePriceUsd > 0 ? ascProduct.basePriceUsd : (previous?.basePriceUsd ?? 4.99);

    const priceOverrides = overridesFromAsc(ascProduct.prices, basePriceUsd, coefficients, ctx);
    overridesKept += Object.keys(priceOverrides).length;

    return {
      productId: ascProduct.productId,
      referenceName: ascProduct.referenceName || ascProduct.productId,
      kind: ascProduct.kind,
      ...(ascProduct.subscriptionPeriod ? { subscriptionPeriod: ascProduct.subscriptionPeriod } : {}),
      basePriceUsd,
      priceOverrides,
      localizations: ascProduct.localizations,
      introOffer: ascProduct.introOffer,
      introOfferOverrides: ascProduct.introOfferOverrides,
      promotionalOffers: mergePromotionalOffers(ascProduct, coefficients, ctx),
      // Apple does not expose the source file, so a local screenshot choice survives a pull.
      reviewScreenshot: previous?.reviewScreenshot ?? null,
    };
  });

  const groups: SubscriptionGroup[] = snapshot.groups.map((group) => ({
    referenceName: group.referenceName,
    appleId: group.appleId,
    productIds: group.productIds,
    localizations: group.localizations,
  }));

  const document = appDocumentSchema.parse({
    ...base,
    subscriptionGroups: groups,
    products,
    pricing: {
      source: "App Store Connect",
      appliedAt: new Date().toISOString().slice(0, 10),
      coefficients,
    },
    updatedAt: new Date().toISOString(),
  });

  return {
    document,
    derivedCoefficients: Object.keys(coefficients).length,
    overridesKept,
  };
}

/* -------------------------------------------------------------------------- */
/* Diffing                                                                     */
/* -------------------------------------------------------------------------- */

export interface FieldChange {
  readonly field: string;
  readonly before: string;
  readonly after: string;
}

export interface DocumentDiff {
  readonly added: Array<{ productId: string; kind: string; referenceName: string }>;
  readonly removed: Array<{ productId: string; kind: string; referenceName: string }>;
  readonly changed: Array<{ productId: string; changes: FieldChange[] }>;
  readonly groupsChanged: boolean;
  readonly coefficientsChanged: number;
  readonly isEmpty: boolean;
}

function describeIntro(offer: Product["introOffer"]): string {
  if (!offer) return "(none)";
  const price = offer.priceUsd ? ` $${offer.priceUsd}` : "";
  return `${offer.mode}/${offer.duration}×${offer.periods}${price}`;
}

/**
 * Compare two keyed collections by value and summarise the difference.
 *
 * Returns null when they hold the same entries with the same content, so a
 * caller can treat "no change" and "changed" the same way it treats a scalar
 * field. The summary names how many entries appeared, vanished and were edited,
 * because "39 → 39" on its own reads as no change at all.
 */
function describeMapChange<T>(
  before: Readonly<Record<string, T>>,
  after: Readonly<Record<string, T>>,
  identity: (value: T) => string,
): { before: string; after: string } | null {
  let added = 0;
  let removed = 0;
  let edited = 0;

  for (const key of new Set([...Object.keys(before), ...Object.keys(after)])) {
    const prev = before[key];
    const next = after[key];
    if (prev === undefined) added += 1;
    else if (next === undefined) removed += 1;
    else if (identity(prev) !== identity(next)) edited += 1;
  }

  if (added === 0 && removed === 0 && edited === 0) return null;

  const parts: string[] = [];
  if (added > 0) parts.push(`${added} added`);
  if (removed > 0) parts.push(`${removed} removed`);
  if (edited > 0) parts.push(`${edited} edited`);

  return {
    before: `${Object.keys(before).length}`,
    after: `${Object.keys(after).length} · ${parts.join(", ")}`,
  };
}

/** A promotional offer list keyed by its offer code, which is its identity. */
function offersByCode(offers: readonly PromotionalOffer[] | undefined): Record<string, PromotionalOffer> {
  const out: Record<string, PromotionalOffer> = {};
  for (const offer of offers ?? []) out[offer.code] = offer;
  return out;
}

export function diffDocuments(before: AppDocument, after: AppDocument): DocumentDiff {
  const beforeProducts = new Map(before.products.map((p) => [p.productId, p]));
  const afterProducts = new Map(after.products.map((p) => [p.productId, p]));

  const added = [...afterProducts.values()]
    .filter((p) => !beforeProducts.has(p.productId))
    .map((p) => ({ productId: p.productId, kind: p.kind, referenceName: p.referenceName }));

  const removed = [...beforeProducts.values()]
    .filter((p) => !afterProducts.has(p.productId))
    .map((p) => ({ productId: p.productId, kind: p.kind, referenceName: p.referenceName }));

  const changed: DocumentDiff["changed"] = [];
  for (const [productId, next] of afterProducts) {
    const prev = beforeProducts.get(productId);
    if (!prev) continue;
    const changes: FieldChange[] = [];

    if (prev.referenceName !== next.referenceName) {
      changes.push({ field: "referenceName", before: prev.referenceName, after: next.referenceName });
    }
    if (prev.kind !== next.kind) {
      changes.push({ field: "kind", before: prev.kind, after: next.kind });
    }
    if (prev.subscriptionPeriod !== next.subscriptionPeriod) {
      changes.push({
        field: "period",
        before: prev.subscriptionPeriod ?? "—",
        after: next.subscriptionPeriod ?? "—",
      });
    }
    if (Math.abs(prev.basePriceUsd - next.basePriceUsd) > 0.001) {
      changes.push({
        field: "basePriceUsd",
        before: `$${prev.basePriceUsd}`,
        after: `$${next.basePriceUsd}`,
      });
    }
    // Counts are compared by value, not by size: Apple renaming a display name
    // or repricing a territory leaves the count identical, and a diff that says
    // "nothing to do" for a real upstream change is worse than no diff at all.
    const localeChange = describeMapChange(
      prev.localizations,
      next.localizations,
      (entry) => `${entry.displayName}|${entry.description}`,
    );
    if (localeChange) {
      changes.push({ field: "localizations", before: localeChange.before, after: localeChange.after });
    }
    const prevIntro = describeIntro(prev.introOffer);
    const nextIntro = describeIntro(next.introOffer);
    if (prevIntro !== nextIntro) {
      changes.push({ field: "introOffer", before: prevIntro, after: nextIntro });
    }
    const promoChange = describeMapChange(
      offersByCode(prev.promotionalOffers),
      offersByCode(next.promotionalOffers),
      (offer) => `${offer.name}|${offer.mode}|${offer.duration}|${offer.periods}|${offer.basePriceUsd}`,
    );
    if (promoChange) {
      changes.push({
        field: "promotionalOffers",
        before: promoChange.before,
        after: promoChange.after,
      });
    }

    const overrideChange = describeMapChange(
      prev.priceOverrides,
      next.priceOverrides,
      (amount) => amount.toFixed(4),
    );
    if (overrideChange) {
      changes.push({
        field: "priceOverrides",
        before: overrideChange.before,
        after: overrideChange.after,
      });
    }

    if (changes.length > 0) changed.push({ productId, changes });
  }

  const groupKey = (doc: AppDocument) =>
    doc.subscriptionGroups
      .map((g) => `${g.referenceName}:${[...g.productIds].sort().join(",")}`)
      .sort()
      .join("|");
  const groupsChanged = groupKey(before) !== groupKey(after);

  let coefficientsChanged = 0;
  for (const territory of TERRITORIES) {
    const prev = before.pricing.coefficients[territory.code];
    const next = after.pricing.coefficients[territory.code];
    if (prev === next) continue;
    if (prev !== undefined && next !== undefined && Math.abs(prev - next) < 1e-6) continue;
    coefficientsChanged += 1;
  }

  return {
    added,
    removed,
    changed,
    groupsChanged,
    coefficientsChanged,
    isEmpty:
      added.length === 0 &&
      removed.length === 0 &&
      changed.length === 0 &&
      !groupsChanged &&
      coefficientsChanged === 0,
  };
}
