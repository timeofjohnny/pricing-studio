import {
  OFFER_DURATIONS,
  OFFER_MODES,
  PRODUCT_KINDS,
  SUBSCRIPTION_PERIODS,
  type OfferDuration,
  type OfferMode,
  type ProductKind,
  type SubscriptionPeriod,
} from "../domain/apple";
import type { IntroOffer } from "../domain/schema";
import { ascGetAll, decodeAscId, relationshipId } from "./client";

/**
 * Read an app's catalog, prices and offers out of App Store Connect.
 *
 * This produces a faithful snapshot of what Apple currently holds; converting it
 * into a studio document (deriving coefficients, splitting overrides) is the job
 * of `merge.ts`, so the raw read stays easy to reason about and to diff.
 */

export interface AscPrice {
  /** In the territory's own currency, which the local catalog already knows. */
  readonly amount: number;
}

export interface AscPromotionalOffer {
  readonly appleId: string;
  readonly code: string;
  readonly name: string;
  readonly mode: OfferMode;
  readonly duration: OfferDuration;
  readonly periods: number;
  readonly basePriceUsd: number;
  readonly prices: Record<string, AscPrice>;
}

export interface AscProduct {
  readonly appleId: string;
  readonly productId: string;
  readonly referenceName: string;
  readonly kind: ProductKind;
  readonly subscriptionPeriod?: SubscriptionPeriod;
  readonly basePriceUsd: number;
  readonly prices: Record<string, AscPrice>;
  readonly localizations: Record<string, { displayName: string; description: string }>;
  readonly introOffer: IntroOffer | null;
  readonly introOfferOverrides: Record<string, IntroOffer | null>;
  readonly promotionalOffers: AscPromotionalOffer[];
}

export interface AscGroup {
  readonly appleId: string;
  readonly referenceName: string;
  readonly productIds: string[];
  readonly localizations: Record<string, { name: string }>;
}

export interface AscSnapshot {
  readonly groups: AscGroup[];
  readonly products: AscProduct[];
  readonly warnings: string[];
}

export interface AscAppSummary {
  readonly appId: string;
  readonly bundleId: string;
  readonly name: string;
  readonly sku: string;
  readonly primaryLocale: string;
}

export async function listAscApps(): Promise<AscAppSummary[]> {
  const response = await ascGetAll<{
    bundleId?: string;
    name?: string;
    sku?: string;
    primaryLocale?: string;
  }>("/v1/apps", { limit: 200 });

  return response.data
    .map((app) => ({
      appId: app.id,
      bundleId: app.attributes?.bundleId ?? "",
      name: app.attributes?.name ?? "",
      sku: app.attributes?.sku ?? "",
      primaryLocale: app.attributes?.primaryLocale ?? "",
    }))
    .sort((a, b) => a.name.localeCompare(b.name));
}

export async function fetchAppSummary(appId: string): Promise<AscAppSummary> {
  const apps = await listAscApps();
  const found = apps.find((a) => a.appId === appId);
  if (!found) throw new Error(`app ${appId} is not visible to these API credentials`);
  return found;
}

export async function pullFromAsc(appId: string): Promise<AscSnapshot> {
  if (!/^\d+$/.test(appId)) throw new Error("App Store Connect app id must be numeric");
  const warnings: string[] = [];

  const [iapList, groupList] = await Promise.all([
    ascGetAll<{ productId?: string; name?: string; inAppPurchaseType?: string }>(
      `/v1/apps/${appId}/inAppPurchasesV2`,
      { limit: 200 },
    ),
    ascGetAll<{ referenceName?: string }>(`/v1/apps/${appId}/subscriptionGroups`, { limit: 200 }),
  ]);

  const groups: AscGroup[] = [];
  const subscriptions: Array<{
    appleId: string;
    productId: string;
    referenceName: string;
    period: SubscriptionPeriod | undefined;
  }> = [];

  for (const group of groupList.data) {
    const [subList, localizationList] = await Promise.all([
      ascGetAll<{ productId?: string; name?: string; subscriptionPeriod?: string }>(
        `/v1/subscriptionGroups/${group.id}/subscriptions`,
        { limit: 200 },
      ),
      ascGetAll<{ locale?: string; name?: string }>(
        `/v1/subscriptionGroups/${group.id}/subscriptionGroupLocalizations`,
        { limit: 200 },
      ).catch((error: unknown) => {
        warnings.push(`group "${group.attributes?.referenceName}" localizations: ${String(error)}`);
        return { data: [], included: [], meta: null };
      }),
    ]);

    const groupSubs = subList.data.map((sub) => ({
      appleId: sub.id,
      productId: sub.attributes?.productId ?? "",
      referenceName: sub.attributes?.name ?? "",
      period: asSubscriptionPeriod(sub.attributes?.subscriptionPeriod),
    }));
    subscriptions.push(...groupSubs);

    const localizations: Record<string, { name: string }> = {};
    for (const loc of localizationList.data) {
      const locale = loc.attributes?.locale;
      const name = loc.attributes?.name;
      if (locale && name) localizations[locale] = { name };
    }

    groups.push({
      appleId: group.id,
      referenceName: group.attributes?.referenceName ?? "",
      productIds: groupSubs.map((s) => s.productId).filter(Boolean),
      localizations,
    });
  }

  const iaps = iapList.data.map((iap) => ({
    appleId: iap.id,
    productId: iap.attributes?.productId ?? "",
    referenceName: iap.attributes?.name ?? "",
    kind: asProductKind(iap.attributes?.inAppPurchaseType),
  }));

  const products = await Promise.all([
    ...subscriptions.map(async (sub): Promise<AscProduct> => {
      const [prices, localizations, intro, promos] = await Promise.all([
        pullSubscriptionPrices(sub.appleId),
        pullLocalizations(`/v1/subscriptions/${sub.appleId}/subscriptionLocalizations`),
        pullIntroOffers(sub.appleId, warnings),
        pullPromotionalOffers(sub.appleId, warnings),
      ]);
      return {
        appleId: sub.appleId,
        productId: sub.productId,
        referenceName: sub.referenceName,
        kind: "subscription",
        ...(sub.period ? { subscriptionPeriod: sub.period } : {}),
        basePriceUsd: prices.USA?.amount ?? 0,
        prices,
        localizations,
        introOffer: intro.base,
        introOfferOverrides: intro.overrides,
        promotionalOffers: promos,
      };
    }),
    ...iaps.map(async (iap): Promise<AscProduct> => {
      const [prices, localizations] = await Promise.all([
        pullIapPrices(iap.appleId),
        pullLocalizations(`/v2/inAppPurchases/${iap.appleId}/inAppPurchaseLocalizations`),
      ]);
      return {
        appleId: iap.appleId,
        productId: iap.productId,
        referenceName: iap.referenceName,
        kind: iap.kind,
        basePriceUsd: prices.USA?.amount ?? 0,
        prices,
        localizations,
        introOffer: null,
        introOfferOverrides: {},
        promotionalOffers: [],
      };
    }),
  ]);

  return { groups, products, warnings };
}

async function pullLocalizations(
  path: string,
): Promise<Record<string, { displayName: string; description: string }>> {
  try {
    const response = await ascGetAll<{ locale?: string; name?: string; description?: string }>(path, {
      limit: 200,
    });
    const out: Record<string, { displayName: string; description: string }> = {};
    for (const item of response.data) {
      const locale = item.attributes?.locale;
      if (!locale) continue;
      out[locale] = {
        displayName: item.attributes?.name ?? "",
        description: item.attributes?.description ?? "",
      };
    }
    return out;
  } catch {
    return {};
  }
}

async function pullSubscriptionPrices(subscriptionId: string): Promise<Record<string, AscPrice>> {
  const response = await ascGetAll(`/v1/subscriptions/${subscriptionId}/prices`, {
    include: "subscriptionPricePoint,territory",
    limit: 200,
  });

  const pricePoints = new Map<string, number>();
  for (const item of response.included) {
    if (item.type !== "subscriptionPricePoints") continue;
    const value = Number.parseFloat((item.attributes as { customerPrice?: string })?.customerPrice ?? "");
    if (Number.isFinite(value)) pricePoints.set(item.id, value);
  }

  const out: Record<string, AscPrice> = {};
  for (const entry of response.data) {
    // Slot 0 is the price new subscribers pay; other slots are scheduled changes.
    const decoded = decodeAscId(entry.id);
    if (String(decoded?.p ?? "") !== "0") continue;
    const territory = relationshipId(entry, "territory");
    const pricePointId = relationshipId(entry, "subscriptionPricePoint");
    const amount = pricePointId ? pricePoints.get(pricePointId) : undefined;
    if (!territory || amount === undefined) continue;
    out[territory] = { amount };
  }
  return out;
}

async function pullIapPrices(iapId: string): Promise<Record<string, AscPrice>> {
  const out: Record<string, AscPrice> = {};
  // Apple keeps the explicitly-set prices in manualPrices and the auto-equalized
  // remainder in automaticPrices; both together describe the live grid.
  const lists = await Promise.all(
    (["manualPrices", "automaticPrices"] as const).map((which) =>
      ascGetAll(`/v1/inAppPurchasePriceSchedules/${iapId}/${which}`, {
        include: "inAppPurchasePricePoint,territory",
        limit: 200,
      }).catch(() => null),
    ),
  );

  for (const response of lists) {
    if (!response) continue;
    const pricePoints = new Map<string, number>();
    for (const item of response.included) {
      if (item.type !== "inAppPurchasePricePoints") continue;
      const value = Number.parseFloat((item.attributes as { customerPrice?: string })?.customerPrice ?? "");
      if (Number.isFinite(value)) pricePoints.set(item.id, value);
    }
    for (const entry of response.data) {
      const territory = relationshipId(entry, "territory");
      const pricePointId = relationshipId(entry, "inAppPurchasePricePoint");
      const amount = pricePointId ? pricePoints.get(pricePointId) : undefined;
      if (!territory || amount === undefined) continue;
      out[territory] = { amount };
    }
  }
  return out;
}

/**
 * Introductory offers live one-per-territory upstream. We fold them into a
 * default (the most common tuple) plus per-territory exceptions, which is how
 * the studio models them and how a user thinks about them.
 */
async function pullIntroOffers(
  subscriptionId: string,
  warnings: string[],
): Promise<{ base: IntroOffer | null; overrides: Record<string, IntroOffer | null> }> {
  let response;
  try {
    response = await ascGetAll<{
      offerMode?: string;
      duration?: string;
      numberOfPeriods?: number;
      endDate?: string | null;
    }>(`/v1/subscriptions/${subscriptionId}/introductoryOffers`, {
      include: "territory,subscriptionPricePoint",
      limit: 200,
    });
  } catch (error) {
    warnings.push(`introductory offers for ${subscriptionId}: ${String(error)}`);
    return { base: null, overrides: {} };
  }

  const pricePoints = new Map<string, number>();
  for (const item of response.included) {
    if (item.type !== "subscriptionPricePoints") continue;
    const value = Number.parseFloat((item.attributes as { customerPrice?: string })?.customerPrice ?? "");
    if (Number.isFinite(value)) pricePoints.set(item.id, value);
  }

  const byTerritory = new Map<string, IntroOffer & { localPrice?: number }>();
  const tally = new Map<string, number>();

  for (const entry of response.data) {
    const attributes = entry.attributes ?? {};
    const territory = relationshipId(entry, "territory");
    if (!territory) continue;
    // Time-limited offers are outside the model — the studio only writes always-on ones.
    if (attributes.endDate) continue;
    if (!attributes.offerMode || !attributes.duration) continue;
    if (!isOfferMode(attributes.offerMode) || !isOfferDuration(attributes.duration)) continue;

    const periods = Number.isFinite(attributes.numberOfPeriods) ? attributes.numberOfPeriods! : 1;
    const pricePointId = relationshipId(entry, "subscriptionPricePoint");
    const localPrice = pricePointId ? pricePoints.get(pricePointId) : undefined;

    byTerritory.set(territory, {
      mode: attributes.offerMode,
      duration: attributes.duration,
      periods,
      ...(localPrice !== undefined ? { localPrice } : {}),
    });
    const key = `${attributes.offerMode}|${attributes.duration}|${periods}`;
    tally.set(key, (tally.get(key) ?? 0) + 1);
  }

  if (tally.size === 0) return { base: null, overrides: {} };

  let bestKey = "";
  let bestCount = -1;
  for (const [key, count] of tally) {
    if (count > bestCount) {
      bestKey = key;
      bestCount = count;
    }
  }
  const [mode, duration, periodsRaw] = bestKey.split("|") as [OfferMode, OfferDuration, string];
  const base: IntroOffer = { mode, duration, periods: Number.parseInt(periodsRaw, 10) || 1 };
  if (mode !== "FREE_TRIAL") {
    // USA quotes in USD, so its price point is the canonical USD intro price.
    const usa = byTerritory.get("USA");
    if (usa?.localPrice !== undefined) base.priceUsd = usa.localPrice;
  }

  const overrides: Record<string, IntroOffer | null> = {};
  for (const [territory, offer] of byTerritory) {
    if (offer.mode === base.mode && offer.duration === base.duration && offer.periods === base.periods) {
      continue;
    }
    overrides[territory] = {
      mode: offer.mode,
      duration: offer.duration,
      periods: offer.periods,
      ...(offer.mode !== "FREE_TRIAL" && offer.localPrice !== undefined
        ? { priceUsd: offer.localPrice }
        : {}),
    };
  }

  return { base, overrides };
}

async function pullPromotionalOffers(
  subscriptionId: string,
  warnings: string[],
): Promise<AscPromotionalOffer[]> {
  let response;
  try {
    response = await ascGetAll<{
      offerCode?: string;
      name?: string;
      offerMode?: string;
      duration?: string;
      numberOfPeriods?: number;
    }>(`/v1/subscriptions/${subscriptionId}/promotionalOffers`, { limit: 200 });
  } catch (error) {
    warnings.push(`promotional offers for ${subscriptionId}: ${String(error)}`);
    return [];
  }

  const offers: AscPromotionalOffer[] = [];
  for (const entry of response.data) {
    const attributes = entry.attributes ?? {};
    if (!attributes.offerCode || !attributes.offerMode || !attributes.duration) continue;
    if (!isOfferMode(attributes.offerMode) || !isOfferDuration(attributes.duration)) continue;

    let priceResponse;
    try {
      priceResponse = await ascGetAll(`/v1/subscriptionPromotionalOffers/${entry.id}/prices`, {
        include: "subscriptionPricePoint,territory",
        limit: 200,
      });
    } catch (error) {
      warnings.push(`prices for promo offer ${attributes.offerCode}: ${String(error)}`);
      continue;
    }

    const pricePoints = new Map<string, number>();
    for (const item of priceResponse.included) {
      if (item.type !== "subscriptionPricePoints") continue;
      const value = Number.parseFloat((item.attributes as { customerPrice?: string })?.customerPrice ?? "");
      if (Number.isFinite(value)) pricePoints.set(item.id, value);
    }

    const prices: Record<string, AscPrice> = {};
    for (const price of priceResponse.data) {
      const territory = relationshipId(price, "territory");
      const pricePointId = relationshipId(price, "subscriptionPricePoint");
      const amount = pricePointId ? pricePoints.get(pricePointId) : undefined;
      if (!territory || amount === undefined) continue;
      prices[territory] = { amount };
    }

    offers.push({
      appleId: entry.id,
      code: attributes.offerCode,
      name: attributes.name ?? attributes.offerCode,
      mode: attributes.offerMode,
      duration: attributes.duration,
      periods: Number.isFinite(attributes.numberOfPeriods) ? attributes.numberOfPeriods! : 1,
      basePriceUsd: prices.USA?.amount ?? 0,
      prices,
    });
  }
  return offers;
}

function asProductKind(value: string | undefined): ProductKind {
  return value && (PRODUCT_KINDS as readonly string[]).includes(value)
    ? (value as ProductKind)
    : "NON_CONSUMABLE";
}

function asSubscriptionPeriod(value: string | undefined): SubscriptionPeriod | undefined {
  return value && (SUBSCRIPTION_PERIODS as readonly string[]).includes(value)
    ? (value as SubscriptionPeriod)
    : undefined;
}

function isOfferMode(value: string): value is OfferMode {
  return (OFFER_MODES as readonly string[]).includes(value);
}

function isOfferDuration(value: string): value is OfferDuration {
  return (OFFER_DURATIONS as readonly string[]).includes(value);
}
