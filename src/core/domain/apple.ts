/**
 * Enumerations mirroring the App Store Connect API vocabulary.
 *
 * These are the only place where Apple's exact string values live; everything
 * downstream imports from here so a rename never has to be chased through the
 * codebase.
 */

export const PRODUCT_KINDS = [
  "subscription",
  "NON_CONSUMABLE",
  "CONSUMABLE",
  "NON_RENEWING_SUBSCRIPTION",
] as const;
export type ProductKind = (typeof PRODUCT_KINDS)[number];

export const SUBSCRIPTION_PERIODS = [
  "ONE_WEEK",
  "ONE_MONTH",
  "TWO_MONTHS",
  "THREE_MONTHS",
  "SIX_MONTHS",
  "ONE_YEAR",
] as const;
export type SubscriptionPeriod = (typeof SUBSCRIPTION_PERIODS)[number];

export const OFFER_DURATIONS = [
  "THREE_DAYS",
  "ONE_WEEK",
  "TWO_WEEKS",
  "ONE_MONTH",
  "TWO_MONTHS",
  "THREE_MONTHS",
  "SIX_MONTHS",
  "ONE_YEAR",
] as const;
export type OfferDuration = (typeof OFFER_DURATIONS)[number];

export const OFFER_MODES = ["FREE_TRIAL", "PAY_AS_YOU_GO", "PAY_UP_FRONT"] as const;
export type OfferMode = (typeof OFFER_MODES)[number];

/** Locales App Store Connect accepts for product and group localizations. */
export const APPLE_LOCALES = [
  "ar-SA",
  "ca",
  "cs",
  "da",
  "de-DE",
  "el",
  "en-AU",
  "en-CA",
  "en-GB",
  "en-US",
  "es-ES",
  "es-MX",
  "fi",
  "fr-CA",
  "fr-FR",
  "he",
  "hi",
  "hr",
  "hu",
  "id",
  "it",
  "ja",
  "ko",
  "ms",
  "nl-NL",
  "no",
  "pl",
  "pt-BR",
  "pt-PT",
  "ro",
  "ru",
  "sk",
  "sv",
  "th",
  "tr",
  "uk",
  "vi",
  "zh-Hans",
  "zh-Hant",
] as const;

export const APPLE_LOCALE_NAMES: Record<string, string> = {
  "ar-SA": "Arabic (Saudi Arabia)",
  ca: "Catalan",
  cs: "Czech",
  da: "Danish",
  "de-DE": "German (Germany)",
  el: "Greek",
  "en-AU": "English (Australia)",
  "en-CA": "English (Canada)",
  "en-GB": "English (UK)",
  "en-US": "English (US)",
  "es-ES": "Spanish (Spain)",
  "es-MX": "Spanish (Mexico)",
  fi: "Finnish",
  "fr-CA": "French (Canada)",
  "fr-FR": "French (France)",
  he: "Hebrew",
  hi: "Hindi",
  hr: "Croatian",
  hu: "Hungarian",
  id: "Indonesian",
  it: "Italian",
  ja: "Japanese",
  ko: "Korean",
  ms: "Malay",
  "nl-NL": "Dutch",
  no: "Norwegian",
  pl: "Polish",
  "pt-BR": "Portuguese (Brazil)",
  "pt-PT": "Portuguese (Portugal)",
  ro: "Romanian",
  ru: "Russian",
  sk: "Slovak",
  sv: "Swedish",
  th: "Thai",
  tr: "Turkish",
  uk: "Ukrainian",
  vi: "Vietnamese",
  "zh-Hans": "Chinese (Simplified)",
  "zh-Hant": "Chinese (Traditional)",
};

/** Apple's territory catalog size — used as a completeness check before pushing. */
export const APPLE_TERRITORY_COUNT = 175;

/**
 * Currencies Apple quotes without decimal places. A price of "1200 JPY" is
 * whole-yen; formatting or rounding to cents would be wrong.
 */
export const ZERO_DECIMAL_CURRENCIES = new Set([
  "BHD",
  "BIF",
  "CLP",
  "CVE",
  "DJF",
  "GNF",
  "HUF",
  "IDR",
  "IRR",
  "ISK",
  "JPY",
  "KHR",
  "KMF",
  "KRW",
  "KZT",
  "LAK",
  "LYD",
  "MGA",
  "MNT",
  "NGN",
  "OMR",
  "PYG",
  "RWF",
  "TND",
  "TWD",
  "UGX",
  "UYI",
  "VND",
  "VUV",
  "XAF",
  "XCD",
  "XOF",
  "XPF",
]);

export function isZeroDecimal(currency: string): boolean {
  return ZERO_DECIMAL_CURRENCIES.has(currency);
}

export function isSubscription(kind: ProductKind): boolean {
  return kind === "subscription";
}
