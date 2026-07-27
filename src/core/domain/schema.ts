import { z } from "zod";
import {
  OFFER_DURATIONS,
  OFFER_MODES,
  PRODUCT_KINDS,
  SUBSCRIPTION_PERIODS,
} from "./apple";

export const SCHEMA_VERSION = 2;

/* -------------------------------------------------------------------------- */
/* Primitives                                                                  */
/* -------------------------------------------------------------------------- */

/** ISO-3 territory code, e.g. "USA". Apple's identifier for a storefront. */
export const territoryCodeSchema = z.string().regex(/^[A-Z]{3}$/, "expected an ISO-3 territory code");

// A bundle id names a directory, so it has to start with a letter or digit:
// the plain character class also matched ".." and ".", which resolve to the
// parent of the apps folder rather than to an app.
export const bundleIdSchema = z
  .string()
  .min(1)
  .regex(
    /^[A-Za-z0-9][A-Za-z0-9._-]*$/,
    "bundle id starts with a letter or digit and may contain dots, dashes and underscores",
  );

export const productIdSchema = z
  .string()
  .min(1)
  .regex(/^[A-Za-z0-9._{}-]+$/, "product id may contain letters, digits, dots, dashes, underscores and {bundle}");

export const slugSchema = z
  .string()
  .min(1)
  .regex(/^[a-z0-9._-]+$/i, "slug may contain letters, digits, dots, dashes and underscores");

export const offerCodeSchema = z
  .string()
  .min(1)
  .regex(/^[A-Za-z0-9_-]+$/, "offer code may contain letters, digits, dashes and underscores");

/** iso3 → amount in that territory's local currency. */
export const priceOverridesSchema = z.record(territoryCodeSchema, z.number().positive());

/** iso3 → coefficient applied to the product's base USD price. */
export const coefficientsSchema = z.record(territoryCodeSchema, z.number().positive());

/* -------------------------------------------------------------------------- */
/* Offers                                                                      */
/* -------------------------------------------------------------------------- */

export const introOfferSchema = z
  .object({
    mode: z.enum(OFFER_MODES),
    duration: z.enum(OFFER_DURATIONS),
    periods: z.number().int().min(1).max(12).default(1),
    /**
     * Required for PAY_AS_YOU_GO / PAY_UP_FRONT — Apple needs a concrete price
     * point, and a free trial must not carry one.
     */
    priceUsd: z.number().positive().optional(),
  })
  .refine((o) => o.mode === "FREE_TRIAL" || typeof o.priceUsd === "number", {
    message: "PAY_AS_YOU_GO and PAY_UP_FRONT offers require priceUsd",
    path: ["priceUsd"],
  });

export type IntroOffer = z.infer<typeof introOfferSchema>;

/**
 * `null` means "explicitly no offer in this territory" — distinct from an absent
 * key, which means "fall back to the product default".
 */
export const introOfferOverridesSchema = z.record(
  territoryCodeSchema,
  introOfferSchema.nullable(),
);

export const promotionalOfferSchema = z.object({
  /** Immutable once pushed — Apple reserves the code even after deletion. */
  code: offerCodeSchema,
  name: z.string().min(1),
  mode: z.enum(OFFER_MODES),
  duration: z.enum(OFFER_DURATIONS),
  periods: z.number().int().min(1).max(12).default(1),
  basePriceUsd: z.number().positive(),
  priceOverrides: priceOverridesSchema.default({}),
  /** Apple-assigned id, present once the offer exists upstream. */
  appleId: z.string().optional(),
});

export type PromotionalOffer = z.infer<typeof promotionalOfferSchema>;

/* -------------------------------------------------------------------------- */
/* Localizations                                                               */
/* -------------------------------------------------------------------------- */

export const productLocalizationSchema = z.object({
  displayName: z.string().max(30).default(""),
  description: z.string().max(45).default(""),
});

export const groupLocalizationSchema = z.object({
  name: z.string().max(30).default(""),
});

export const productLocalizationsSchema = z.record(z.string(), productLocalizationSchema);
export const groupLocalizationsSchema = z.record(z.string(), groupLocalizationSchema);

/* -------------------------------------------------------------------------- */
/* Products and groups                                                         */
/* -------------------------------------------------------------------------- */

export const productSchema = z
  .object({
    productId: productIdSchema,
    referenceName: z.string().min(1).max(64),
    kind: z.enum(PRODUCT_KINDS),
    subscriptionPeriod: z.enum(SUBSCRIPTION_PERIODS).optional(),
    basePriceUsd: z.number().positive(),
    /**
     * Explicit per-territory prices only. Everything not listed here is derived
     * from basePriceUsd × coefficient × FX and snapped to an Apple price point,
     * so the document never stores 175 redundant computed values.
     */
    priceOverrides: priceOverridesSchema.default({}),
    localizations: productLocalizationsSchema.default({}),
    introOffer: introOfferSchema.nullable().default(null),
    introOfferOverrides: introOfferOverridesSchema.default({}),
    /**
     * Absent means "leave promotional offers on Apple alone"; an empty array
     * means "delete every promotional offer upstream". The distinction is load-
     * bearing: a config that never pulled promos must not wipe them.
     */
    promotionalOffers: z.array(promotionalOfferSchema).optional(),
    /** Overrides the app-level review screenshot for this product. */
    reviewScreenshot: z.string().nullable().default(null),
  })
  .refine((p) => p.kind !== "subscription" || Boolean(p.subscriptionPeriod), {
    message: "subscriptions require a subscriptionPeriod",
    path: ["subscriptionPeriod"],
  });

export type Product = z.infer<typeof productSchema>;

export const subscriptionGroupSchema = z.object({
  referenceName: z.string().min(1).max(64),
  /** Apple-assigned id; lets a push find the group again after a rename. */
  appleId: z.string().optional(),
  productIds: z.array(productIdSchema).default([]),
  localizations: groupLocalizationsSchema.default({}),
});

export type SubscriptionGroup = z.infer<typeof subscriptionGroupSchema>;

/* -------------------------------------------------------------------------- */
/* App document                                                                */
/* -------------------------------------------------------------------------- */

export const appPricingSchema = z.object({
  /** Name of the preset the coefficients came from, for provenance display. */
  source: z.string().nullable().default(null),
  appliedAt: z.string().nullable().default(null),
  coefficients: coefficientsSchema.default({}),
});

export const appDocumentSchema = z.object({
  schemaVersion: z.literal(SCHEMA_VERSION),
  bundleId: bundleIdSchema,
  /** App Store Connect numeric app id; empty until the user fills it in. */
  ascAppId: z.string().regex(/^\d*$/, "ASC app id is numeric").default(""),
  name: z.string().default(""),
  reviewScreenshot: z.string().nullable().default(null),
  pricing: appPricingSchema.default({ source: null, appliedAt: null, coefficients: {} }),
  subscriptionGroups: z.array(subscriptionGroupSchema).default([]),
  products: z.array(productSchema).default([]),
  updatedAt: z.string().default(() => new Date().toISOString()),
});

export type AppDocument = z.infer<typeof appDocumentSchema>;

/* -------------------------------------------------------------------------- */
/* Preset                                                                      */
/* -------------------------------------------------------------------------- */

export const presetSchema = z.object({
  schemaVersion: z.literal(SCHEMA_VERSION),
  slug: slugSchema,
  name: z.string().min(1),
  description: z.string().default(""),
  coefficients: coefficientsSchema,
  origin: z
    .object({
      kind: z.enum(["worldbank-ppp", "big-mac", "snapshot", "manual"]),
      generatedAt: z.string(),
    })
    .optional(),
});

export type Preset = z.infer<typeof presetSchema>;

/* -------------------------------------------------------------------------- */
/* Template                                                                    */
/* -------------------------------------------------------------------------- */

/**
 * A template is a catalog blueprint: products and groups without any per-country
 * pricing. `{bundle}` inside product ids is substituted with the target app's
 * bundle id when the template is applied.
 */
export const templateSchema = z.object({
  schemaVersion: z.literal(SCHEMA_VERSION),
  slug: slugSchema,
  name: z.string().min(1),
  description: z.string().default(""),
  subscriptionGroups: z.array(subscriptionGroupSchema).default([]),
  products: z.array(productSchema).default([]),
});

export type Template = z.infer<typeof templateSchema>;

/* -------------------------------------------------------------------------- */
/* Workspace configuration and caches                                          */
/* -------------------------------------------------------------------------- */

export const workspaceConfigSchema = z.object({
  activeAppId: z.string().nullable().default(null),
  /** Applied to newly created apps so they start with a full coefficient set. */
  defaultPresetSlug: z.string().nullable().default(null),
});

export type WorkspaceConfig = z.infer<typeof workspaceConfigSchema>;

export const fxRatesSchema = z.object({
  fetchedAt: z.string(),
  /** Publication date of the upstream rate snapshot. */
  date: z.string(),
  base: z.literal("EUR"),
  rates: z.record(z.string(), z.number().positive()),
});

export type FxRates = z.infer<typeof fxRatesSchema>;

export const pricePointCatalogSchema = z.object({
  fetchedAt: z.string(),
  /** currency → ascending list of customer prices Apple offers in it. */
  byCurrency: z.record(z.string(), z.array(z.number())),
});

export type PricePointCatalog = z.infer<typeof pricePointCatalogSchema>;

/* -------------------------------------------------------------------------- */
/* Factories                                                                   */
/* -------------------------------------------------------------------------- */

export function createEmptyApp(input: {
  bundleId: string;
  ascAppId?: string;
  name?: string;
  coefficients?: Record<string, number>;
  source?: string | null;
}): AppDocument {
  const today = new Date().toISOString().slice(0, 10);
  return appDocumentSchema.parse({
    schemaVersion: SCHEMA_VERSION,
    bundleId: input.bundleId,
    ascAppId: input.ascAppId ?? "",
    name: input.name ?? "",
    reviewScreenshot: null,
    pricing: {
      source: input.source ?? null,
      appliedAt: input.coefficients ? today : null,
      coefficients: input.coefficients ?? {},
    },
    subscriptionGroups: [],
    products: [],
    updatedAt: new Date().toISOString(),
  });
}
