import {
  OFFER_DURATIONS,
  OFFER_MODES,
  PRODUCT_KINDS,
  SUBSCRIPTION_PERIODS,
  type OfferDuration,
  type OfferMode,
  type ProductKind,
  type SubscriptionPeriod,
} from "../domain/apple";
import {
  SCHEMA_VERSION,
  appDocumentSchema,
  presetSchema,
  templateSchema,
  type AppDocument,
  type IntroOffer,
  type Preset,
  type Product,
  type PromotionalOffer,
  type SubscriptionGroup,
  type Template,
} from "../domain/schema";
import { getTerritory } from "../domain/territory";
import type { PricingContext } from "../pricing/resolve";
import { normalizeAmount, resolvePrice } from "../pricing/resolve";
import {
  legacyAmount,
  type LegacyAppDocument,
  type LegacyIntroOffer,
  type LegacyPreset,
  type LegacyProduct,
  type LegacySubscriptionGroup,
  type LegacyTemplate,
} from "./legacy-types";

/**
 * Migration from the 1.x on-disk format.
 *
 * The substantive change is in how prices are stored. 1.x wrote every computed
 * per-country price back into `local_prices`, so the file could not distinguish
 * "the user pinned this price" from "the formula produced this price" — and any
 * later coefficient change was silently ignored for all 175 territories. Here we
 * recompute each price from base × coefficient × FX and keep an override only
 * where the stored value genuinely differs.
 */

/**
 * Review screenshots lived in `appicon/` and now live in `assets/`. The bytes
 * are copied by the migration command; here the stored path is rewritten so the
 * document keeps pointing at a file that exists after the old folder is deleted.
 */
function migrateAssetPath(stored: string | undefined | null): string | null {
  if (!stored) return null;
  return stored.startsWith("appicon/") ? `assets/${stored.slice("appicon/".length)}` : stored;
}

export interface MigrationReport {
  /** Overrides kept because they diverge from the computed price. */
  overridesKept: number;
  /** Stored prices dropped because the formula reproduces them. */
  overridesDropped: number;
  coefficients: number;
  products: number;
  groups: number;
  warnings: string[];
}

export function emptyReport(): MigrationReport {
  return {
    overridesKept: 0,
    overridesDropped: 0,
    coefficients: 0,
    products: 0,
    groups: 0,
    warnings: [],
  };
}

/**
 * A stored price counts as an override when it differs from what the formula
 * would produce. Comparison happens after snapping, in the currency's own
 * precision, so floating-point noise never manufactures a fake override.
 */
function isMeaningfulOverride(
  stored: number,
  computed: number,
  currency: string,
): boolean {
  const a = normalizeAmount(stored, currency);
  const b = normalizeAmount(computed, currency);
  return Math.abs(a - b) > 0.005;
}

function coefficientsFromTiers(
  tiers: LegacyAppDocument["tiers"],
): Record<string, number> {
  const out: Record<string, number> = {};
  for (const [key, entries] of Object.entries(tiers ?? {})) {
    const coefficient = Number.parseFloat(key);
    if (!Number.isFinite(coefficient) || coefficient <= 0) continue;
    for (const entry of entries ?? []) {
      const code = typeof entry === "string" ? entry : entry?.code;
      if (code && getTerritory(code)) out[code] = coefficient;
    }
  }
  return out;
}

function migrateIntroOffer(legacy: LegacyIntroOffer | null | undefined): IntroOffer | null {
  if (!legacy?.mode || !legacy.duration) return null;
  if (!isOfferMode(legacy.mode) || !isOfferDuration(legacy.duration)) return null;
  const periods = Number.isFinite(legacy.periods) ? Math.trunc(legacy.periods!) : 1;
  const offer: IntroOffer = {
    mode: legacy.mode,
    duration: legacy.duration,
    periods: periods >= 1 ? periods : 1,
  };
  if (legacy.mode !== "FREE_TRIAL") {
    const price = legacy.price_usd;
    // A paid intro offer without a price cannot be pushed; drop it rather than
    // carry an invalid record forward.
    if (typeof price !== "number" || !(price > 0)) return null;
    return { ...offer, priceUsd: price };
  }
  return offer;
}

function migrateProductKind(type: string | undefined): ProductKind {
  if (type && (PRODUCT_KINDS as readonly string[]).includes(type)) return type as ProductKind;
  return "NON_CONSUMABLE";
}

function isOfferMode(value: string): value is OfferMode {
  return (OFFER_MODES as readonly string[]).includes(value);
}

function isOfferDuration(value: string): value is OfferDuration {
  return (OFFER_DURATIONS as readonly string[]).includes(value);
}

function isSubscriptionPeriod(value: string | undefined): value is SubscriptionPeriod {
  return Boolean(value) && (SUBSCRIPTION_PERIODS as readonly string[]).includes(value!);
}

/**
 * Split stored per-territory prices into genuine overrides, discarding the ones
 * the pricing formula reproduces. Without a pricing context (no FX cache yet)
 * every stored price is kept, since we cannot prove it is derivable.
 */
function migratePriceOverrides(
  stored: Record<string, unknown> | undefined,
  basePriceUsd: number,
  coefficients: Record<string, number>,
  ctx: PricingContext | null,
  report: MigrationReport,
): Record<string, number> {
  const out: Record<string, number> = {};
  for (const [code, entry] of Object.entries(stored ?? {})) {
    const amount = legacyAmount(entry as never);
    if (amount === null) continue;
    const territory = getTerritory(code);
    if (!territory) continue;

    const coefficient = coefficients[code];
    if (ctx && coefficient !== undefined) {
      const computed = resolvePrice(
        { basePriceUsd, priceOverrides: {} },
        territory,
        coefficient,
        ctx,
      );
      if (!isMeaningfulOverride(amount, computed.amount, territory.currency)) {
        report.overridesDropped += 1;
        continue;
      }
    }
    out[code] = normalizeAmount(amount, territory.currency);
    report.overridesKept += 1;
  }
  return out;
}

function migratePromotionalOffers(
  legacy: LegacyProduct,
  coefficients: Record<string, number>,
  ctx: PricingContext | null,
  report: MigrationReport,
): PromotionalOffer[] | undefined {
  if (!Array.isArray(legacy.promotional_offers)) return undefined;
  const offers: PromotionalOffer[] = [];
  for (const raw of legacy.promotional_offers) {
    if (!raw?.offer_code) continue;
    if (!raw.offer_mode || !isOfferMode(raw.offer_mode)) {
      report.warnings.push(`promo offer ${raw.offer_code}: unknown mode "${raw.offer_mode}" — skipped`);
      continue;
    }
    if (!raw.duration || !isOfferDuration(raw.duration)) {
      report.warnings.push(`promo offer ${raw.offer_code}: unknown duration "${raw.duration}" — skipped`);
      continue;
    }
    const basePriceUsd = raw.base_price_usd && raw.base_price_usd > 0 ? raw.base_price_usd : 0.99;
    offers.push({
      code: raw.offer_code,
      name: raw.name || raw.offer_code,
      mode: raw.offer_mode,
      duration: raw.duration,
      periods: raw.number_of_periods && raw.number_of_periods >= 1 ? raw.number_of_periods : 1,
      basePriceUsd,
      priceOverrides: migratePriceOverrides(raw.local_prices, basePriceUsd, coefficients, ctx, report),
      ...(raw.apple_id ? { appleId: raw.apple_id } : {}),
    });
  }
  return offers;
}

function migrateProduct(
  legacy: LegacyProduct,
  coefficients: Record<string, number>,
  ctx: PricingContext | null,
  report: MigrationReport,
): Product | null {
  const productId = legacy.product_id;
  if (!productId) {
    report.warnings.push("product without product_id — skipped");
    return null;
  }
  const kind = migrateProductKind(legacy.type);
  const basePriceUsd = legacy.base_price_usd && legacy.base_price_usd > 0 ? legacy.base_price_usd : 4.99;

  const localizations: Product["localizations"] = {};
  for (const [locale, value] of Object.entries(legacy.localizations ?? {})) {
    localizations[locale] = {
      displayName: (value?.display_name ?? "").slice(0, 30),
      description: (value?.description ?? "").slice(0, 45),
    };
  }

  const introOfferOverrides: Product["introOfferOverrides"] = {};
  for (const [code, value] of Object.entries(legacy.intro_offer_overrides ?? {})) {
    if (!getTerritory(code)) continue;
    introOfferOverrides[code] = value === null ? null : migrateIntroOffer(value);
  }

  const subscriptionPeriod = isSubscriptionPeriod(legacy.subscription_period)
    ? legacy.subscription_period
    : undefined;

  if (kind === "subscription" && !subscriptionPeriod) {
    report.warnings.push(`${productId}: subscription without a valid period — defaulted to ONE_MONTH`);
  }

  return {
    productId,
    referenceName: legacy.reference_name || productId,
    kind,
    ...(kind === "subscription"
      ? { subscriptionPeriod: subscriptionPeriod ?? ("ONE_MONTH" as SubscriptionPeriod) }
      : {}),
    basePriceUsd,
    priceOverrides: migratePriceOverrides(legacy.local_prices, basePriceUsd, coefficients, ctx, report),
    localizations,
    introOffer: migrateIntroOffer(legacy.intro_offer),
    introOfferOverrides,
    ...(() => {
      const promos = migratePromotionalOffers(legacy, coefficients, ctx, report);
      return promos === undefined ? {} : { promotionalOffers: promos };
    })(),
    reviewScreenshot: migrateAssetPath(legacy.review_screenshot),
  };
}

function migrateGroup(legacy: LegacySubscriptionGroup): SubscriptionGroup | null {
  if (!legacy.reference_name) return null;
  const localizations: SubscriptionGroup["localizations"] = {};
  for (const [locale, value] of Object.entries(legacy.localizations ?? {})) {
    localizations[locale] = { name: (value?.name ?? "").slice(0, 30) };
  }
  return {
    referenceName: legacy.reference_name,
    ...(legacy.apple_id ? { appleId: legacy.apple_id } : {}),
    productIds: legacy.product_ids ?? [],
    localizations,
  };
}

export function migrateAppDocument(
  legacy: LegacyAppDocument,
  options: { bundleId?: string; pricing?: PricingContext | null } = {},
): { document: AppDocument; report: MigrationReport } {
  const report = emptyReport();
  const ctx = options.pricing ?? null;

  const coefficients = coefficientsFromTiers(legacy.tiers);
  report.coefficients = Object.keys(coefficients).length;

  const products: Product[] = [];
  for (const raw of legacy.products ?? []) {
    const product = migrateProduct(raw, coefficients, ctx, report);
    if (product) products.push(product);
  }
  report.products = products.length;

  const groups: SubscriptionGroup[] = [];
  for (const raw of legacy.subscription_groups ?? []) {
    const group = migrateGroup(raw);
    if (group) groups.push(group);
  }
  report.groups = groups.length;

  const bundleId = options.bundleId ?? legacy.bundle_id ?? "";
  if (!bundleId) report.warnings.push("document has no bundle_id");

  const document = appDocumentSchema.parse({
    schemaVersion: SCHEMA_VERSION,
    bundleId,
    ascAppId: legacy.app_id ?? "",
    name: legacy._meta?.name ?? "",
    reviewScreenshot: migrateAssetPath(legacy.review_screenshot),
    pricing: {
      source: legacy._index_strategy?.source ?? null,
      appliedAt: legacy._index_strategy?.applied_at ?? legacy._last_regenerated ?? null,
      coefficients,
    },
    subscriptionGroups: groups,
    products,
    updatedAt: new Date().toISOString(),
  } satisfies Record<string, unknown>);

  return { document, report };
}

export function migratePreset(legacy: LegacyPreset, slug: string): Preset {
  return presetSchema.parse({
    schemaVersion: SCHEMA_VERSION,
    slug,
    name: legacy.name || slug,
    description: legacy.description ?? "",
    coefficients: coefficientsFromTiers(legacy.tiers),
  });
}

export function migrateTemplate(legacy: LegacyTemplate, slug: string): Template {
  const report = emptyReport();
  const products: Product[] = [];
  for (const raw of legacy.products ?? []) {
    // Templates never carry per-country prices; drop whatever a snapshot left behind.
    const product = migrateProduct({ ...raw, local_prices: undefined }, {}, null, report);
    if (product) products.push({ ...product, priceOverrides: {} });
  }
  const groups: SubscriptionGroup[] = [];
  for (const raw of legacy.subscription_groups ?? []) {
    const group = migrateGroup(raw);
    if (group) groups.push(group);
  }
  return templateSchema.parse({
    schemaVersion: SCHEMA_VERSION,
    slug,
    name: legacy.name || slug,
    description: legacy.description ?? "",
    subscriptionGroups: groups,
    products,
  });
}
