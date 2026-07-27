import { describe, expect, it } from "vitest";
import { getTerritory } from "@/core/domain/territory";
import { makeDocument, makePricingContext, makeProduct } from "@/test/factories";
import { productLine } from "./lines";
import { formatLocalAmount, normalizeAmount, resolveLineAcrossTerritories, resolvePrice } from "./resolve";

const ctx = makePricingContext();
const usa = getTerritory("USA")!;
const jpn = getTerritory("JPN")!;

describe("resolvePrice", () => {
  it("derives a price from base × coefficient × fx, snapped to the ladder", () => {
    const price = resolvePrice({ basePriceUsd: 39.99, priceOverrides: {} }, usa, 1, ctx);
    expect(price.source).toBe("computed");
    expect(price.amount).toBe(39.99);
    expect(price.currency).toBe("USD");
  });

  it("applies the coefficient before snapping", () => {
    const price = resolvePrice({ basePriceUsd: 39.99, priceOverrides: {} }, usa, 0.5, ctx);
    // 19.995 raw, and 19.99 is the charming point next to it.
    expect(price.raw).toBeCloseTo(19.995, 3);
    expect(price.amount).toBe(19.99);
  });

  it("rounds zero-decimal currencies to whole units", () => {
    const price = resolvePrice({ basePriceUsd: 30, priceOverrides: {} }, jpn, 1, ctx);
    expect(Number.isInteger(price.amount)).toBe(true);
  });

  it("prefers an explicit override and marks it as one", () => {
    const price = resolvePrice(
      { basePriceUsd: 39.99, priceOverrides: { USA: 24.99 } },
      usa,
      1,
      ctx,
    );
    expect(price.source).toBe("override");
    expect(price.amount).toBe(24.99);
  });

  it("ignores an override that is not a positive number", () => {
    const price = resolvePrice({ basePriceUsd: 39.99, priceOverrides: { USA: 0 } }, usa, 1, ctx);
    expect(price.source).toBe("computed");
  });

  it("reports the USD equivalent of a local amount", () => {
    const price = resolvePrice({ basePriceUsd: 39.99, priceOverrides: {} }, jpn, 1, ctx);
    // JPY is 160 per EUR and USD is 1.1 per EUR, so ~145 JPY per USD.
    expect(price.usd).toBeGreaterThan(20);
    expect(price.usd).toBeLessThan(60);
  });
});

describe("resolveLineAcrossTerritories", () => {
  it("covers every territory that has a coefficient", () => {
    const doc = makeDocument();
    const resolved = resolveLineAcrossTerritories(productLine(doc.products[0]!), doc, ctx);
    expect([...resolved.keys()].sort()).toEqual(["AUT", "EGY", "JPN", "USA"]);
  });

  /**
   * A pull records a pinned price for territories whose price no coefficient can
   * reproduce — including territories it derived no coefficient for at all.
   * Dropping those made a pull → push round trip lose them silently.
   */
  it("keeps a pinned price in a territory with no coefficient", () => {
    const doc = makeDocument({
      pricing: { source: null, appliedAt: null, coefficients: { USA: 1 } },
      products: [makeProduct({ priceOverrides: { JPN: 3000 } })],
    });

    const resolved = resolveLineAcrossTerritories(productLine(doc.products[0]!), doc, ctx);
    expect(resolved.get("JPN")).toMatchObject({ amount: 3000, source: "override" });
  });

  it("still skips a territory with neither a coefficient nor a pin", () => {
    const doc = makeDocument({
      pricing: { source: null, appliedAt: null, coefficients: { USA: 1 } },
      products: [makeProduct({ priceOverrides: { JPN: 3000 } })],
    });

    const resolved = resolveLineAcrossTerritories(productLine(doc.products[0]!), doc, ctx);
    expect(resolved.has("AUT")).toBe(false);
  });
});

describe("amount formatting", () => {
  it("keeps two decimals for ordinary currencies", () => {
    expect(formatLocalAmount(39.99, "USD")).toBe("39.99 USD");
    expect(normalizeAmount(39.994, "USD")).toBe(39.99);
  });

  it("drops decimals for zero-decimal currencies", () => {
    expect(formatLocalAmount(3000, "JPY")).toBe("3,000 JPY");
    expect(normalizeAmount(2999.6, "JPY")).toBe(3000);
  });
});
