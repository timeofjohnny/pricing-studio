import { ascGetAll } from "../asc/client";
import { pricePointCatalogSchema, type PricePointCatalog } from "../domain/schema";

/**
 * Apple's price-point ladder, harvested through the App Store Connect API.
 *
 * Price points are universal per currency, so one existing subscription or IAP
 * anywhere in the account is enough to enumerate them, and one territory per
 * currency is enough to cover the catalog — 43 requests instead of 175.
 */

interface PriceSource {
  readonly kind: "subscription" | "iap";
  readonly id: string;
}

async function findAnyPriceSource(): Promise<PriceSource> {
  const apps = await ascGetAll("/v1/apps", { limit: 200 });

  for (const app of apps.data) {
    try {
      const groups = await ascGetAll(`/v1/apps/${app.id}/subscriptionGroups`, { limit: 5 });
      for (const group of groups.data) {
        const subscriptions = await ascGetAll(`/v1/subscriptionGroups/${group.id}/subscriptions`, {
          limit: 1,
        });
        const first = subscriptions.data[0];
        if (first) return { kind: "subscription", id: first.id };
      }
    } catch {
      /* Try the next app. */
    }
    try {
      const iaps = await ascGetAll(`/v1/apps/${app.id}/inAppPurchasesV2`, { limit: 1 });
      const first = iaps.data[0];
      if (first) return { kind: "iap", id: first.id };
    } catch {
      /* Try the next app. */
    }
  }

  throw new Error(
    "No subscription or in-app purchase exists in this account yet — Apple exposes price points only through an existing product.",
  );
}

async function fetchPricesForTerritory(source: PriceSource, territory: string): Promise<number[]> {
  const path =
    source.kind === "subscription"
      ? `/v1/subscriptions/${source.id}/pricePoints`
      : `/v2/inAppPurchases/${source.id}/pricePoints`;

  const response = await ascGetAll<{ customerPrice?: string }>(path, {
    "filter[territory]": territory,
    limit: 200,
  });

  const prices = new Set<number>();
  for (const point of response.data) {
    const value = Number.parseFloat(point.attributes?.customerPrice ?? "");
    if (Number.isFinite(value)) prices.add(value);
  }
  return [...prices].sort((a, b) => a - b);
}

export interface PricePointProgress {
  (message: string): void;
}

export async function fetchPricePointCatalog(
  onProgress: PricePointProgress = () => {},
): Promise<PricePointCatalog> {
  const source = await findAnyPriceSource();
  onProgress(`Using ${source.kind} ${source.id} to enumerate price points`);

  const territories = await ascGetAll<{ currency?: string }>("/v1/territories", { limit: 200 });

  // One representative territory per currency.
  const representative = new Map<string, string>();
  for (const territory of territories.data) {
    const currency = territory.attributes?.currency;
    if (currency && !representative.has(currency)) representative.set(currency, territory.id);
  }
  onProgress(`${representative.size} currencies to sample`);

  const byCurrency: Record<string, number[]> = {};
  const entries = [...representative.entries()];
  const BATCH = 5;

  for (let offset = 0; offset < entries.length; offset += BATCH) {
    const batch = entries.slice(offset, offset + BATCH);
    await Promise.all(
      batch.map(async ([currency, territory]) => {
        try {
          const prices = await fetchPricesForTerritory(source, territory);
          if (prices.length > 0) byCurrency[currency] = prices;
          onProgress(`${currency}: ${prices.length} price points`);
        } catch (error) {
          onProgress(`${currency}: failed — ${error instanceof Error ? error.message : String(error)}`);
        }
      }),
    );
  }

  if (Object.keys(byCurrency).length === 0) {
    throw new Error("App Store Connect returned no price points");
  }

  return pricePointCatalogSchema.parse({
    fetchedAt: new Date().toISOString(),
    byCurrency,
  });
}
