import { FxTable } from "@/core/pricing/fx";
import { PricePointTable } from "@/core/pricing/price-points";
import type { PricingContext } from "@/core/pricing/resolve";
import { loadReferenceData } from "../repositories/cache-repository";

/**
 * Assembling the pricing context used by both the server (push, migration) and
 * the browser (live preview). The client gets the same raw tables, so a price it
 * shows is byte-for-byte the price a push sends.
 */

export interface PricingSnapshot {
  readonly context: PricingContext;
  /** Serialisable form handed to the browser. */
  readonly tables: {
    readonly fx: { date: string; ageDays: number; rates: Record<string, number> };
    readonly pricePoints: Record<string, number[]>;
  };
  readonly notices: string[];
}

export async function loadPricingSnapshot(): Promise<PricingSnapshot> {
  const reference = await loadReferenceData();
  const fx = new FxTable(reference.fx);
  const pricePoints = new PricePointTable(reference.pricePoints);

  return {
    context: { fx, pricePoints },
    tables: {
      fx: {
        date: reference.fx.date,
        ageDays: snapshotAgeDays(reference.fx.date),
        rates: reference.fx.rates,
      },
      pricePoints: reference.pricePoints?.byCurrency ?? {},
    },
    notices: reference.notices,
  };
}

/** Whole days between a snapshot's publication date and now. */
function snapshotAgeDays(date: string): number {
  const published = Date.parse(date);
  if (!Number.isFinite(published)) return Number.POSITIVE_INFINITY;
  return Math.max(0, Math.floor((Date.now() - published) / 86_400_000));
}

export async function loadPricingContext(): Promise<PricingContext> {
  return (await loadPricingSnapshot()).context;
}
