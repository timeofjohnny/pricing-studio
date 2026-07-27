import type { FxRates } from "../domain/schema";

/**
 * Exchange-rate lookups.
 *
 * Upstream rates are quoted against EUR; the studio thinks in USD, so every
 * lookup is normalised to "how many units of `currency` per 1 USD".
 */
export class FxTable {
  private readonly perEur: Record<string, number>;
  private readonly usdPerEur: number;

  readonly date: string;

  constructor(rates: FxRates) {
    this.perEur = rates.rates;
    this.date = rates.date;
    // Fall back to a plausible EUR/USD if the feed omitted USD, so a partial
    // snapshot degrades to slightly-off prices rather than division by zero.
    this.usdPerEur = rates.rates.USD ?? 1.16;
  }

  /** Units of `currency` per 1 USD. Returns 1 for USD and for unknown currencies. */
  rateToUsd(currency: string): number {
    if (currency === "USD") return 1;
    const perEur = this.perEur[currency];
    if (!perEur) return 1;
    return perEur / this.usdPerEur;
  }

  /** Convert a USD amount into `currency`, before any price-point snapping. */
  fromUsd(amountUsd: number, currency: string): number {
    return amountUsd * this.rateToUsd(currency);
  }

  /** Convert a local amount back to its USD equivalent. */
  toUsd(amount: number, currency: string): number {
    const rate = this.rateToUsd(currency);
    return rate === 0 ? amount : amount / rate;
  }

  has(currency: string): boolean {
    return currency === "USD" || currency in this.perEur;
  }
}

export const FX_MAX_AGE_MS = 24 * 60 * 60 * 1000;

/**
 * Rates are stale when either the fetch or the quoted snapshot is over a day
 * old. Checking both matters: a cache carried over from an older workspace can
 * be recent on disk while the rates inside it are months out of date.
 */
export function isFxStale(rates: Pick<FxRates, "fetchedAt" | "date">, now = Date.now()): boolean {
  const fetched = Date.parse(rates.fetchedAt);
  if (!Number.isFinite(fetched) || now - fetched > FX_MAX_AGE_MS) return true;

  const published = Date.parse(rates.date);
  return Number.isFinite(published) && now - published > FX_MAX_AGE_MS;
}
