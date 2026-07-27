import { describe, expect, it } from "vitest";
import { makeDocument, makeProduct } from "@/test/factories";
import { diffDocuments } from "./merge";

/**
 * The pull diff.
 *
 * Comparing collections by size made a whole class of upstream change invisible:
 * Apple repricing a pinned territory, renaming a display name or changing an
 * offer all keep the count identical, and the UI then said the workspace already
 * matched.
 */

describe("diffDocuments", () => {
  it("reports nothing for identical documents", () => {
    const doc = makeDocument();
    expect(diffDocuments(doc, structuredClone(doc)).isEmpty).toBe(true);
  });

  it("lists an added product", () => {
    const before = makeDocument();
    const after = makeDocument({
      products: [...before.products, makeProduct({ productId: "com.example.app.weekly", subscriptionPeriod: "ONE_WEEK" })],
    });
    expect(diffDocuments(before, after).added.map((p) => p.productId)).toEqual([
      "com.example.app.weekly",
    ]);
  });

  it("lists a product that exists only locally", () => {
    const before = makeDocument();
    const after = makeDocument({ products: [] });
    expect(diffDocuments(before, after).removed.map((p) => p.productId)).toEqual([
      "com.example.app.yearly",
    ]);
  });

  it("notices a changed base price", () => {
    const before = makeDocument();
    const after = makeDocument({ products: [makeProduct({ basePriceUsd: 49.99 })] });
    const change = diffDocuments(before, after).changed[0]?.changes.find(
      (c) => c.field === "basePriceUsd",
    );
    expect(change).toMatchObject({ before: "$39.99", after: "$49.99" });
  });

  it("notices a repriced pin even though the count is unchanged", () => {
    const before = makeDocument({ products: [makeProduct({ priceOverrides: { JPN: 1200 } })] });
    const after = makeDocument({ products: [makeProduct({ priceOverrides: { JPN: 1500 } })] });

    const diff = diffDocuments(before, after);
    expect(diff.isEmpty).toBe(false);
    expect(diff.changed[0]!.changes.find((c) => c.field === "priceOverrides")).toMatchObject({
      before: "1",
      after: "1 · 1 edited",
    });
  });

  it("distinguishes a swapped pin from an unchanged one", () => {
    const before = makeDocument({ products: [makeProduct({ priceOverrides: { JPN: 1200 } })] });
    const after = makeDocument({ products: [makeProduct({ priceOverrides: { AUT: 1200 } })] });

    const change = diffDocuments(before, after).changed[0]!.changes.find(
      (c) => c.field === "priceOverrides",
    );
    expect(change!.after).toMatch(/1 added/);
    expect(change!.after).toMatch(/1 removed/);
  });

  it("notices a renamed localization", () => {
    const before = makeDocument({
      products: [makeProduct({ localizations: { "en-US": { displayName: "Pro", description: "" } } })],
    });
    const after = makeDocument({
      products: [
        makeProduct({ localizations: { "en-US": { displayName: "Pro Plus", description: "" } } }),
      ],
    });

    const diff = diffDocuments(before, after);
    expect(diff.isEmpty).toBe(false);
    expect(diff.changed[0]!.changes.find((c) => c.field === "localizations")).toMatchObject({
      after: "1 · 1 edited",
    });
  });

  it("ignores a localization map that only changed order", () => {
    const before = makeDocument({
      products: [
        makeProduct({
          localizations: {
            "en-US": { displayName: "Pro", description: "" },
            de: { displayName: "Pro", description: "" },
          },
        }),
      ],
    });
    const after = makeDocument({
      products: [
        makeProduct({
          localizations: {
            de: { displayName: "Pro", description: "" },
            "en-US": { displayName: "Pro", description: "" },
          },
        }),
      ],
    });

    expect(diffDocuments(before, after).isEmpty).toBe(true);
  });

  it("notices a repriced promotional offer", () => {
    const offer = {
      code: "WINBACK",
      name: "Winback",
      mode: "PAY_UP_FRONT" as const,
      duration: "ONE_MONTH" as const,
      periods: 1,
      basePriceUsd: 19.99,
      priceOverrides: {},
    };
    const before = makeDocument({ products: [makeProduct({ promotionalOffers: [offer] })] });
    const after = makeDocument({
      products: [makeProduct({ promotionalOffers: [{ ...offer, basePriceUsd: 14.99 }] })],
    });

    const diff = diffDocuments(before, after);
    expect(diff.changed[0]!.changes.find((c) => c.field === "promotionalOffers")).toMatchObject({
      after: "1 · 1 edited",
    });
  });

  it("counts changed coefficients", () => {
    const before = makeDocument();
    const after = makeDocument({
      pricing: { source: null, appliedAt: null, coefficients: { USA: 1, AUT: 0.8, JPN: 1.1, EGY: 0.4 } },
    });
    expect(diffDocuments(before, after).coefficientsChanged).toBe(1);
  });

  it("ignores a coefficient that only differs by floating-point noise", () => {
    const before = makeDocument();
    const after = makeDocument({
      pricing: {
        source: null,
        appliedAt: null,
        coefficients: { USA: 1, AUT: 0.9 + 1e-12, JPN: 1.1, EGY: 0.4 },
      },
    });
    expect(diffDocuments(before, after).coefficientsChanged).toBe(0);
  });

  it("notices a regrouped product", () => {
    const before = makeDocument();
    const after = makeDocument({
      subscriptionGroups: [{ referenceName: "Example Pro", productIds: [], localizations: {} }],
    });
    expect(diffDocuments(before, after).groupsChanged).toBe(true);
  });
});
