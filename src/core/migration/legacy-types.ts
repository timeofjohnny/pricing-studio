/**
 * Shapes of the pre-2.0 JSON files, as they exist on disk.
 *
 * Everything is optional and loosely typed on purpose: these files were written
 * by hand and by four different scripts over time, so the migration reads them
 * defensively rather than trusting a schema.
 */

export interface LegacyLocalPrice {
  amount?: number;
  currency?: string;
}

export interface LegacyIntroOffer {
  mode?: string;
  duration?: string;
  periods?: number;
  price_usd?: number;
}

export interface LegacyPromotionalOffer {
  apple_id?: string;
  offer_code?: string;
  name?: string;
  offer_mode?: string;
  duration?: string;
  number_of_periods?: number;
  base_price_usd?: number;
  local_prices?: Record<string, LegacyLocalPrice | number>;
}

export interface LegacyProduct {
  product_id?: string;
  reference_name?: string;
  type?: string;
  subscription_period?: string;
  subscription_period_days?: number;
  base_price_usd?: number;
  local_prices?: Record<string, LegacyLocalPrice | number>;
  asc_prices?: Record<string, LegacyLocalPrice>;
  localizations?: Record<string, { display_name?: string; description?: string }>;
  intro_offer?: LegacyIntroOffer;
  intro_offer_overrides?: Record<string, LegacyIntroOffer | null>;
  promotional_offers?: LegacyPromotionalOffer[];
  review_screenshot?: string;
}

export interface LegacySubscriptionGroup {
  apple_id?: string;
  reference_name?: string;
  product_ids?: string[];
  localizations?: Record<string, { name?: string }>;
}

export interface LegacyPricingRow {
  country?: string;
  iso2?: string;
  name_ru?: string;
  name_en?: string;
  currency?: string;
  fx_to_usd?: number;
  coefficient?: number;
}

export interface LegacyAppDocument {
  app_id?: string;
  bundle_id?: string;
  review_screenshot?: string;
  subscription_groups?: LegacySubscriptionGroup[];
  products?: LegacyProduct[];
  /** coefficient (as a string key) → territory codes in that bucket. */
  tiers?: Record<string, Array<string | { code?: string }>>;
  pricing?: Record<string, LegacyPricingRow[]> | LegacyPricingRow[];
  _meta?: { name?: string; description?: string };
  _index_strategy?: { source?: string; applied_at?: string };
  _last_regenerated?: string;
}

export interface LegacyPreset {
  name?: string;
  description?: string;
  countries?: Array<{
    country?: string;
    iso2?: string;
    name_ru?: string;
    name_en?: string;
    currency?: string;
    region?: string;
  }>;
  tiers?: Record<string, Array<string | { code?: string }>>;
}

export interface LegacyTemplate {
  name?: string;
  description?: string;
  subscription_groups?: LegacySubscriptionGroup[];
  products?: LegacyProduct[];
}

/** Read `local_prices` entries that were stored either as numbers or as objects. */
export function legacyAmount(entry: LegacyLocalPrice | number | undefined): number | null {
  if (typeof entry === "number") return Number.isFinite(entry) && entry > 0 ? entry : null;
  const amount = entry?.amount;
  return typeof amount === "number" && Number.isFinite(amount) && amount > 0 ? amount : null;
}
