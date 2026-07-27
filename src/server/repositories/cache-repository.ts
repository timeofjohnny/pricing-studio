import {
  fxRatesSchema,
  pricePointCatalogSchema,
  type FxRates,
  type PricePointCatalog,
} from "@/core/domain/schema";
import { isFxStale } from "@/core/pricing/fx";
import { arePricePointsStale } from "@/core/pricing/price-points";
import { fetchFxRates } from "@/core/sources/fx";
import { fetchPricePointCatalog } from "@/core/sources/price-points";
import { readValidatedOrNull, writeJsonFile } from "../workspace/json-store";
import { paths } from "../workspace/paths";

/**
 * Cached reference data: exchange rates (refreshed daily) and Apple's price-point
 * ladder (refreshed monthly). Both are expensive to fetch and change slowly.
 *
 * A stale cache is always preferred over failing: prices computed from
 * yesterday's rates are useful, an error page is not.
 */

export async function readFxCache(): Promise<FxRates | null> {
  return readValidatedOrNull(paths.fxCache, fxRatesSchema);
}

export async function readPricePointCache(): Promise<PricePointCatalog | null> {
  return readValidatedOrNull(paths.pricePointsCache, pricePointCatalogSchema);
}

export async function refreshFxRates(): Promise<FxRates> {
  const rates = await fetchFxRates();
  await writeJsonFile(paths.fxCache, rates);
  return rates;
}

export async function refreshPricePoints(
  onProgress?: (message: string) => void,
): Promise<PricePointCatalog> {
  const catalog = await fetchPricePointCatalog(onProgress);
  await writeJsonFile(paths.pricePointsCache, catalog);
  return catalog;
}

export interface ReferenceData {
  readonly fx: FxRates;
  readonly pricePoints: PricePointCatalog | null;
  /** Non-fatal problems worth surfacing in the UI. */
  readonly notices: string[];
}

/**
 * Exchange rates good enough to price with. Falls back to the stale cache, then
 * to a USD-only table so a fully offline workspace still renders.
 */
export async function ensureFxRates(): Promise<{ rates: FxRates; notice?: string }> {
  const cached = await readFxCache();
  if (cached && !isFxStale(cached)) return { rates: cached };

  try {
    return { rates: await refreshFxRates() };
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    if (cached) {
      return {
        rates: cached,
        notice: `Using exchange rates from ${cached.date} — refresh failed: ${reason}`,
      };
    }
    return {
      rates: fxRatesSchema.parse({
        fetchedAt: new Date(0).toISOString(),
        date: "unavailable",
        base: "EUR",
        rates: { EUR: 1, USD: 1 },
      }),
      notice: `Exchange rates unavailable (${reason}) — only USD prices are meaningful until this resolves.`,
    };
  }
}

/**
 * The price-point ladder. Never fetched implicitly: the first sync takes about a
 * minute and needs App Store Connect credentials, so it is an explicit action
 * from the UI or CLI. Without it prices are merely rounded, and the UI says so.
 */
export async function loadReferenceData(): Promise<ReferenceData> {
  const notices: string[] = [];
  const { rates, notice } = await ensureFxRates();
  if (notice) notices.push(notice);

  const pricePoints = await readPricePointCache();
  if (!pricePoints) {
    notices.push(
      "Apple's price-point catalog has not been synced yet — prices are rounded rather than snapped to real tiers.",
    );
  } else if (arePricePointsStale(pricePoints)) {
    notices.push("Apple's price-point catalog is over 30 days old — consider syncing it again.");
  }

  return { fx: rates, pricePoints, notices };
}
