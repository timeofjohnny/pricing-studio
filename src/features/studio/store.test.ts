import { describe, expect, it } from "vitest";
import { makeDocument, makeProduct } from "@/test/factories";
import { createStudioStore, summarizeChanges } from "./store";

/**
 * The editing model: `baseline` is what sits on disk, `draft` is the proposal,
 * and "unsaved changes" is the difference. Nothing here writes anything.
 */

const tables = {
  fx: { date: "2026-01-01", ageDays: 0, rates: { EUR: 1, USD: 1.1 } },
  pricePoints: { USD: [9.99, 19.99, 39.99] },
};

function makeStore(document = makeDocument()) {
  return createStudioStore({ document, tables });
}

describe("draft editing", () => {
  it("starts with draft and baseline identical", () => {
    const store = makeStore();
    const state = store.getState();
    expect(summarizeChanges(state.baseline, state.draft).total).toBe(0);
  });

  it("counts a changed coefficient", () => {
    const store = makeStore();
    store.getState().setCoefficient("AUT", 0.8);
    const state = store.getState();
    expect(summarizeChanges(state.baseline, state.draft)).toMatchObject({
      coefficients: 1,
      total: 1,
    });
  });

  it("leaves the baseline untouched while editing", () => {
    const store = makeStore();
    store.getState().setCoefficient("AUT", 0.8);
    expect(store.getState().baseline!.pricing.coefficients.AUT).toBe(0.9);
    expect(store.getState().draft!.pricing.coefficients.AUT).toBe(0.8);
  });

  it("restores the baseline on discard", () => {
    const store = makeStore();
    store.getState().setCoefficient("AUT", 0.8);
    store.getState().discard();
    const state = store.getState();
    expect(summarizeChanges(state.baseline, state.draft).total).toBe(0);
  });

  it("counts a pinned price", () => {
    const store = makeStore();
    store.getState().setPriceOverride("com.example.app.yearly", "JPN", 3000);
    const state = store.getState();
    expect(summarizeChanges(state.baseline, state.draft)).toMatchObject({ priceOverrides: 1 });
  });

  it("clears a pin when the override is null", () => {
    const store = makeStore(
      makeDocument({ products: [makeProduct({ priceOverrides: { JPN: 3000 } })] }),
    );
    store.getState().setPriceOverride("com.example.app.yearly", "JPN", null);
    expect(store.getState().draft!.products[0]!.priceOverrides.JPN).toBeUndefined();
  });

  it("adopts the saved document as the new baseline on commit", () => {
    const store = makeStore();
    store.getState().setCoefficient("AUT", 0.8);
    store.getState().commit(store.getState().draft!);
    const state = store.getState();
    expect(summarizeChanges(state.baseline, state.draft).total).toBe(0);
    expect(state.baseline!.pricing.coefficients.AUT).toBe(0.8);
  });
});

describe("proposeDraft", () => {
  /**
   * The proposal used to have its bundle id rewritten to the open app's. A pull
   * of a different app then claimed to be the open one, and saving wrote that
   * app's catalog into this app's file.
   */
  it("keeps the proposed document's own bundle id", () => {
    const store = makeStore();
    const other = makeDocument({ bundleId: "com.other.app", name: "Other" });

    store.getState().proposeDraft(other);

    expect(store.getState().draft!.bundleId).toBe("com.other.app");
    expect(store.getState().baseline!.bundleId).toBe("com.example.app");
  });

  it("shows the proposal as unsaved changes rather than writing it", () => {
    const store = makeStore();
    const repriced = makeDocument({
      pricing: { source: "other", appliedAt: null, coefficients: { USA: 1, AUT: 0.5, JPN: 1.1, EGY: 0.4 } },
    });

    store.getState().proposeDraft(repriced);

    const state = store.getState();
    expect(summarizeChanges(state.baseline, state.draft).total).toBeGreaterThan(0);
    expect(state.baseline!.pricing.coefficients.AUT).toBe(0.9);
  });

  it("is undone by discard", () => {
    const store = makeStore();
    store.getState().proposeDraft(makeDocument({ products: [] }));
    store.getState().discard();
    expect(store.getState().draft!.products).toHaveLength(1);
  });
});

describe("catalog editing", () => {
  it("adds a product", () => {
    const store = makeStore();
    store.getState().upsertProduct(makeProduct({ productId: "com.example.app.weekly", subscriptionPeriod: "ONE_WEEK" }));
    const state = store.getState();
    expect(state.draft!.products).toHaveLength(2);
    expect(summarizeChanges(state.baseline, state.draft).products).toBe(1);
  });

  it("renames a product id and keeps its group membership", () => {
    const store = makeStore();
    const renamed = makeProduct({ productId: "com.example.app.annual" });
    store.getState().upsertProduct(renamed, "com.example.app.yearly");

    const state = store.getState();
    expect(state.draft!.products.map((p) => p.productId)).toEqual(["com.example.app.annual"]);
    expect(state.draft!.subscriptionGroups[0]!.productIds).toEqual(["com.example.app.annual"]);
  });

  it("removes a product from its group when deleted", () => {
    const store = makeStore();
    store.getState().removeProduct("com.example.app.yearly");
    const state = store.getState();
    expect(state.draft!.products).toHaveLength(0);
    expect(state.draft!.subscriptionGroups[0]!.productIds).toEqual([]);
  });

  it("moves a product between groups exclusively", () => {
    const store = makeStore(
      makeDocument({
        subscriptionGroups: [
          { referenceName: "A", productIds: ["com.example.app.yearly"], localizations: {} },
          { referenceName: "B", productIds: [], localizations: {} },
        ],
      }),
    );

    store.getState().assignProductToGroup("com.example.app.yearly", "B");

    const groups = store.getState().draft!.subscriptionGroups;
    expect(groups.find((g) => g.referenceName === "A")!.productIds).toEqual([]);
    expect(groups.find((g) => g.referenceName === "B")!.productIds).toEqual(["com.example.app.yearly"]);
  });

  it("counts an intro offer override", () => {
    const store = makeStore();
    store.getState().setIntroOverride("com.example.app.yearly", ["USA"], null);
    const state = store.getState();
    expect(summarizeChanges(state.baseline, state.draft).introOffers).toBe(1);
  });
});
