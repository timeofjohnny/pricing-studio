import {
  appDocumentSchema,
  productSchema,
  type AppDocument,
  type Product,
  SCHEMA_VERSION,
} from "@/core/domain/schema";
import { FxTable } from "@/core/pricing/fx";
import { PricePointTable } from "@/core/pricing/price-points";
import type { PricingContext } from "@/core/pricing/resolve";

/**
 * Fixtures.
 *
 * Everything goes through the real schemas, so a fixture that stops being valid
 * fails the test rather than quietly exercising a shape the app can never hold.
 */

export function makeProduct(overrides: Partial<Product> = {}): Product {
  return productSchema.parse({
    productId: "com.example.app.yearly",
    referenceName: "Example Yearly",
    kind: "subscription",
    subscriptionPeriod: "ONE_YEAR",
    basePriceUsd: 39.99,
    ...overrides,
  });
}

export function makeDocument(overrides: Partial<AppDocument> = {}): AppDocument {
  return appDocumentSchema.parse({
    schemaVersion: SCHEMA_VERSION,
    bundleId: "com.example.app",
    ascAppId: "1234567890",
    name: "Example",
    pricing: {
      source: "test",
      appliedAt: "2026-01-01",
      coefficients: { USA: 1, AUT: 0.9, JPN: 1.1, EGY: 0.4 },
    },
    subscriptionGroups: [
      { referenceName: "Example Pro", productIds: ["com.example.app.yearly"] },
    ],
    products: [makeProduct()],
    updatedAt: "2026-01-01T00:00:00.000Z",
    ...overrides,
  });
}

/**
 * Exchange rates and price ladders small enough to reason about by hand.
 *
 * EUR is the base, matching the real feed. The ladders carry Apple's usual
 * charm endings so snapping behaviour is exercised rather than assumed.
 */
export function makePricingContext(): PricingContext {
  return {
    fx: new FxTable({
      fetchedAt: "2026-01-01T00:00:00.000Z",
      date: "2026-01-01",
      base: "EUR",
      rates: { EUR: 1, USD: 1.1, JPY: 160, EGP: 55, AUD: 1.6 },
    }),
    pricePoints: new PricePointTable({
      fetchedAt: "2026-01-01T00:00:00.000Z",
      byCurrency: {
        USD: [0.99, 4.99, 9.99, 19.99, 29.99, 39.99, 49.99, 59.99, 99.99],
        EUR: [0.99, 4.99, 9.99, 19.99, 29.99, 39.99, 49.99, 59.99, 99.99],
        JPY: [100, 500, 1000, 2000, 3000, 4000, 5000, 6000, 10000],
        EGP: [49.99, 99.99, 499.99, 999.99, 1999.99, 2649.99, 4999.99],
      },
    }),
  };
}
