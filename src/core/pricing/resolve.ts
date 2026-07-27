import { isZeroDecimal } from "../domain/apple";
import type { AppDocument } from "../domain/schema";
import { TERRITORIES, type Territory } from "../domain/territory";
import { FxTable } from "./fx";
import type { PriceLine } from "./lines";
import { PricePointTable } from "./price-points";

/**
 * Turning a document into concrete prices.
 *
 * The document stores only intent — a base USD price, a per-territory
 * coefficient, and any explicit overrides. Everything a user sees or that gets
 * pushed to Apple is derived here, so the preview in the table and the payload
 * sent upstream can never drift apart.
 */

export type PriceSource = "override" | "computed";

export interface ResolvedPrice {
  /** Amount in the territory's local currency, already on Apple's ladder. */
  readonly amount: number;
  readonly currency: string;
  /** Same amount expressed in USD, for cross-territory comparison. */
  readonly usd: number;
  readonly source: PriceSource;
  /** Pre-snap value; lets the UI show how far the ladder moved the price. */
  readonly raw: number;
}

export interface PricingContext {
  readonly fx: FxTable;
  readonly pricePoints: PricePointTable;
}

export function formatLocalAmount(amount: number, currency: string): string {
  return isZeroDecimal(currency)
    ? `${Math.round(amount).toLocaleString("en-US")} ${currency}`
    : `${amount.toFixed(2)} ${currency}`;
}

/** Round to the precision Apple accepts for the currency. */
export function normalizeAmount(amount: number, currency: string): number {
  return isZeroDecimal(currency) ? Math.round(amount) : Math.round(amount * 100) / 100;
}

export function resolvePrice(
  line: Pick<PriceLine, "basePriceUsd" | "priceOverrides">,
  territory: Territory,
  coefficient: number,
  ctx: PricingContext,
): ResolvedPrice {
  const currency = territory.currency;
  const override = line.priceOverrides[territory.code];

  if (typeof override === "number" && override > 0) {
    return {
      amount: normalizeAmount(override, currency),
      currency,
      usd: round2(ctx.fx.toUsd(override, currency)),
      source: "override",
      raw: override,
    };
  }

  const raw = ctx.fx.fromUsd(line.basePriceUsd * coefficient, currency);
  const amount = ctx.pricePoints.snap(raw, currency);
  return {
    amount,
    currency,
    usd: round2(ctx.fx.toUsd(amount, currency)),
    source: "computed",
    raw,
  };
}

/**
 * The full per-territory price map for a single line — the shape a push needs
 * when it has to send 175 explicit prices to Apple.
 */
export function resolveLineAcrossTerritories(
  line: PriceLine,
  doc: AppDocument,
  ctx: PricingContext,
): Map<string, ResolvedPrice> {
  const out = new Map<string, ResolvedPrice>();
  for (const territory of TERRITORIES) {
    const coefficient = doc.pricing.coefficients[territory.code];
    const pinned = line.priceOverrides[territory.code];
    // A pinned price stands on its own — the coefficient is what it was pinned
    // *instead of*. Requiring one here dropped exactly the prices a pull records
    // for territories it could not derive a coefficient for, so pulling and
    // pushing back was not idempotent: those prices never left the document.
    const hasPin = typeof pinned === "number" && pinned > 0;
    if (coefficient === undefined && !hasPin) continue;
    out.set(territory.code, resolvePrice(line, territory, coefficient ?? 0, ctx));
  }
  return out;
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}
