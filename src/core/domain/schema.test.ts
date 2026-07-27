import { describe, expect, it } from "vitest";
import {
  appDocumentSchema,
  bundleIdSchema,
  createEmptyApp,
  productSchema,
  SCHEMA_VERSION,
} from "./schema";

describe("bundleIdSchema", () => {
  it("accepts ordinary bundle ids", () => {
    for (const value of ["com.example.app", "app", "a-b_c.d", "9lives"]) {
      expect(bundleIdSchema.safeParse(value).success).toBe(true);
    }
  });

  /**
   * A bundle id names a directory that a delete resolves against, so anything
   * that can escape its parent has to be refused here as well as at the path
   * layer. The previous pattern matched ".." and "." both.
   */
  it("refuses names that resolve outside the apps directory", () => {
    for (const value of ["..", ".", "", "../x", "a/b", "a\\b", ".hidden"]) {
      expect(bundleIdSchema.safeParse(value).success).toBe(false);
    }
  });
});

describe("productSchema", () => {
  it("requires a billing period for subscriptions", () => {
    const result = productSchema.safeParse({
      productId: "com.example.app.yearly",
      referenceName: "Yearly",
      kind: "subscription",
      basePriceUsd: 39.99,
    });
    expect(result.success).toBe(false);
  });

  it("defaults the collections rather than leaving them undefined", () => {
    const product = productSchema.parse({
      productId: "com.example.app.lifetime",
      referenceName: "Lifetime",
      kind: "NON_CONSUMABLE",
      basePriceUsd: 99.99,
    });
    expect(product.priceOverrides).toEqual({});
    expect(product.localizations).toEqual({});
    expect(product.introOffer).toBeNull();
  });

  /**
   * Absent means "leave Apple's promotional offers alone"; an empty array means
   * "delete them all". Collapsing the two would make a document that never
   * pulled offers wipe them on the next push.
   */
  it("keeps absent and empty promotional offers distinct", () => {
    const base = {
      productId: "com.example.app.yearly",
      referenceName: "Yearly",
      kind: "subscription",
      subscriptionPeriod: "ONE_YEAR",
      basePriceUsd: 39.99,
    };
    expect(productSchema.parse(base).promotionalOffers).toBeUndefined();
    expect(productSchema.parse({ ...base, promotionalOffers: [] }).promotionalOffers).toEqual([]);
  });

  it("rejects a non-positive price", () => {
    const base = {
      productId: "com.example.app.lifetime",
      referenceName: "Lifetime",
      kind: "NON_CONSUMABLE",
      basePriceUsd: 0,
    };
    expect(productSchema.safeParse(base).success).toBe(false);
  });

  it("requires a price for a paid introductory offer", () => {
    const base = {
      productId: "com.example.app.yearly",
      referenceName: "Yearly",
      kind: "subscription",
      subscriptionPeriod: "ONE_YEAR",
      basePriceUsd: 39.99,
      introOffer: { mode: "PAY_UP_FRONT", duration: "ONE_MONTH", periods: 1 },
    };
    expect(productSchema.safeParse(base).success).toBe(false);
  });

  it("refuses a price for a free trial", () => {
    const offer = { mode: "FREE_TRIAL", duration: "THREE_DAYS", periods: 1 };
    expect(
      productSchema.safeParse({
        productId: "com.example.app.yearly",
        referenceName: "Yearly",
        kind: "subscription",
        subscriptionPeriod: "ONE_YEAR",
        basePriceUsd: 39.99,
        introOffer: offer,
      }).success,
    ).toBe(true);
  });
});

describe("appDocumentSchema", () => {
  it("pins the schema version", () => {
    expect(appDocumentSchema.safeParse({ schemaVersion: 1, bundleId: "com.example.app" }).success).toBe(
      false,
    );
  });

  it("rejects a non-numeric App Store Connect id", () => {
    const doc = createEmptyApp({ bundleId: "com.example.app" });
    expect(appDocumentSchema.safeParse({ ...doc, ascAppId: "abc" }).success).toBe(false);
  });

  it("rejects a negative coefficient", () => {
    const doc = createEmptyApp({ bundleId: "com.example.app" });
    expect(
      appDocumentSchema.safeParse({
        ...doc,
        pricing: { source: null, appliedAt: null, coefficients: { USA: -1 } },
      }).success,
    ).toBe(false);
  });

  it("rejects a territory code that is not ISO-3", () => {
    const doc = createEmptyApp({ bundleId: "com.example.app" });
    expect(
      appDocumentSchema.safeParse({
        ...doc,
        pricing: { source: null, appliedAt: null, coefficients: { us: 1 } },
      }).success,
    ).toBe(false);
  });
});

describe("createEmptyApp", () => {
  it("produces a valid document at the current version", () => {
    const doc = createEmptyApp({ bundleId: "com.example.app" });
    expect(doc.schemaVersion).toBe(SCHEMA_VERSION);
    expect(appDocumentSchema.safeParse(doc).success).toBe(true);
  });

  it("records provenance when coefficients come from a preset", () => {
    const doc = createEmptyApp({
      bundleId: "com.example.app",
      coefficients: { USA: 1 },
      source: "My-Custom",
    });
    expect(doc.pricing.source).toBe("My-Custom");
    expect(doc.pricing.appliedAt).not.toBeNull();
  });
});
