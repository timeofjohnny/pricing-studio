import { describe, expect, it } from "vitest";
import { FX_MAX_AGE_MS, FxTable, isFxStale } from "./fx";

const rates = {
  fetchedAt: "2026-01-02T00:00:00.000Z",
  date: "2026-01-02",
  base: "EUR" as const,
  rates: { EUR: 1, USD: 1.1, JPY: 160 },
};

describe("FxTable", () => {
  it("treats USD as the unit", () => {
    expect(new FxTable(rates).rateToUsd("USD")).toBe(1);
  });

  it("converts EUR-quoted rates into per-USD rates", () => {
    expect(new FxTable(rates).rateToUsd("JPY")).toBeCloseTo(160 / 1.1, 6);
  });

  it("round-trips an amount through USD", () => {
    const fx = new FxTable(rates);
    expect(fx.toUsd(fx.fromUsd(10, "JPY"), "JPY")).toBeCloseTo(10, 6);
  });

  it("falls back to 1 for a currency the feed omits", () => {
    expect(new FxTable(rates).rateToUsd("XYZ")).toBe(1);
  });

  it("survives a feed with no USD rate", () => {
    const partial = new FxTable({ ...rates, rates: { EUR: 1, JPY: 160 } });
    expect(partial.rateToUsd("JPY")).toBeGreaterThan(0);
  });
});

describe("isFxStale", () => {
  const now = Date.parse("2026-01-02T12:00:00.000Z");

  it("accepts rates fetched and published today", () => {
    expect(isFxStale(rates, now)).toBe(false);
  });

  it("rejects rates fetched over a day ago", () => {
    expect(isFxStale({ ...rates, fetchedAt: "2025-12-01T00:00:00.000Z" }, now)).toBe(true);
  });

  /**
   * The migration stamped `fetchedAt` with the time of the migration, which made
   * months-old rates look fresh. The published date is the honest signal.
   */
  it("rejects freshly cached but months-old rates", () => {
    expect(isFxStale({ fetchedAt: new Date(now).toISOString(), date: "2025-10-20" }, now)).toBe(true);
  });

  it("rejects an unparseable fetch timestamp", () => {
    expect(isFxStale({ fetchedAt: "not a date", date: "2026-01-02" }, now)).toBe(true);
  });

  it("tolerates an unparseable published date when the fetch is recent", () => {
    expect(isFxStale({ fetchedAt: new Date(now).toISOString(), date: "" }, now)).toBe(false);
  });

  it("uses a one-day window", () => {
    const justInside = now - FX_MAX_AGE_MS + 1000;
    expect(isFxStale({ fetchedAt: new Date(justInside).toISOString(), date: "2026-01-02" }, now)).toBe(
      false,
    );
  });
});
