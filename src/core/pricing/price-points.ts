import { isZeroDecimal } from "../domain/apple";
import type { PricePointCatalog } from "../domain/schema";

/**
 * Snapping raw amounts onto Apple's price-point ladder.
 *
 * Apple only accepts prices that exist in its per-currency catalog, and among
 * the candidates near a target amount some read far better to a customer
 * (4.99 beats 5.12). `charmPriority` ranks that readability; lower is better.
 */

/**
 * Ranking for whole-number currencies (JPY, KRW, …) where "charm" lives in the
 * trailing digits rather than in cents.
 */
function integerTailPriority(value: number): number {
  const s = String(Math.round(value));
  if (s.length >= 4 && s.endsWith("9999")) return 0;
  if (s.length >= 3 && s.endsWith("999")) return 0;
  if (s.length >= 2 && s.endsWith("99")) return 0;
  if (s.length >= 4 && s.endsWith("9990")) return 1;
  if (s.length >= 4 && s.endsWith("9900")) return 1;
  if (s.length >= 3 && s.endsWith("990")) return 1;
  if (s.length >= 3 && s.endsWith("900")) return 1;
  if (s.endsWith("9")) return 2;
  if (s.length >= 2 && s.endsWith("90")) return 2;
  return 4;
}

export function charmPriority(price: number, currency: string): number {
  if (isZeroDecimal(currency)) return integerTailPriority(price);
  const cents = Math.round((price - Math.trunc(price)) * 100);
  if (cents === 99) return 0;
  if (cents === 95) return 1;
  if (cents === 49) return 2;
  if (cents === 79 || cents === 89 || cents === 29) return 3;
  if (cents === 0) return integerTailPriority(price);
  return 4;
}

/** How far from the target a candidate may sit and still count as "near". */
const SNAP_TOLERANCE = 0.08;

export class PricePointTable {
  private readonly byCurrency: Record<string, number[]>;

  constructor(catalog: PricePointCatalog | null) {
    this.byCurrency = catalog?.byCurrency ?? {};
  }

  get isEmpty(): boolean {
    return Object.keys(this.byCurrency).length === 0;
  }

  forCurrency(currency: string): readonly number[] {
    return this.byCurrency[currency] ?? [];
  }

  /**
   * Pick the price point closest to `amount`, preferring charming values within
   * an 8% band. With no catalog for the currency the amount is merely rounded,
   * which keeps the UI usable before the first catalog sync.
   */
  snap(amount: number, currency: string): number {
    const points = this.byCurrency[currency];
    if (!points || points.length === 0) {
      return isZeroDecimal(currency) ? Math.round(amount) : Math.round(amount * 100) / 100;
    }

    const tolerance = Math.max(amount * SNAP_TOLERANCE, 0.01);
    const near = points.filter((p) => Math.abs(p - amount) <= tolerance);

    if (near.length === 0) {
      let best = points[0]!;
      let bestDelta = Math.abs(best - amount);
      for (const p of points) {
        const delta = Math.abs(p - amount);
        if (delta < bestDelta) {
          best = p;
          bestDelta = delta;
        }
      }
      return best;
    }

    let best = near[0]!;
    let bestCharm = charmPriority(best, currency);
    let bestDelta = Math.abs(best - amount);
    for (const p of near) {
      const charm = charmPriority(p, currency);
      const delta = Math.abs(p - amount);
      if (charm < bestCharm || (charm === bestCharm && delta < bestDelta)) {
        best = p;
        bestCharm = charm;
        bestDelta = delta;
      }
    }
    return best;
  }

  /** The catalog entry nearest to `amount` — used when the user picks a price manually. */
  nearest(amount: number, currency: string): number | null {
    const points = this.byCurrency[currency];
    if (!points || points.length === 0) return null;
    let best = points[0]!;
    for (const p of points) {
      if (Math.abs(p - amount) < Math.abs(best - amount)) best = p;
    }
    return best;
  }
}

export const PRICE_POINTS_MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000;

export function arePricePointsStale(
  catalog: Pick<PricePointCatalog, "fetchedAt"> | null,
  now = Date.now(),
): boolean {
  if (!catalog) return true;
  const fetched = Date.parse(catalog.fetchedAt);
  return !Number.isFinite(fetched) || now - fetched > PRICE_POINTS_MAX_AGE_MS;
}
