// Pull an app's IAP catalog + per-country prices + localizations from App Store Connect.
// Symmetric with push_asc.mjs. All requests go through asc_api.mjs (REST + JWT, no CLI).
//
// Three exports:
//   pullFromAsc(appId)          → raw ASC snapshot
//   mergeAscIntoDoc(doc, asc)   → merge into an existing pricing.json shape, rebuilding tiers from ASC prices
//   diffDocs(current, merged)   → human-readable add/remove/change summary

import fs from "node:fs/promises";
import path from "node:path";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { ascGet, ascGetAll, decodeAscId } from "./asc_api.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");

const PERIOD_DAYS = {
  ONE_WEEK: 7, TWO_WEEKS: 14,
  ONE_MONTH: 30, TWO_MONTHS: 60, THREE_MONTHS: 90, SIX_MONTHS: 180,
  ONE_YEAR: 365,
};

// Lazy lookup of currency by ISO-3 territory — populated from `included` arrays
// across whatever endpoints we hit during a pull. Saves a separate /v1/territories sweep.
const ISO3_TO_CURRENCY = new Map();

export async function pullFromAsc(appId) {
  if (!/^\d+$/.test(String(appId))) throw new Error("invalid app_id");

  // Non-subscription IAPs.
  const iapList = await ascGetAll(`/v1/apps/${appId}/inAppPurchasesV2`, { limit: 200 });
  const iaps = iapList.data.map(d => ({
    id: d.id,
    product_id: d.attributes.productId,
    reference_name: d.attributes.name,
    asc_type: d.attributes.inAppPurchaseType,
  }));

  // Subscription groups + their subscriptions.
  const groupsList = await ascGetAll(`/v1/apps/${appId}/subscriptionGroups`, { limit: 200 });
  const groups = [];
  const subs = [];
  for (const g of groupsList.data) {
    const subList = await ascGetAll(`/v1/subscriptionGroups/${g.id}/subscriptions`, { limit: 200 });
    const groupSubs = subList.data.map(s => ({
      id: s.id,
      product_id: s.attributes.productId,
      reference_name: s.attributes.name,
      subscription_period: s.attributes.subscriptionPeriod,
      group_level: s.attributes.groupLevel,
    }));
    subs.push(...groupSubs);
    // Pull group localizations so they round-trip (push writes them via
    // upsertGroupLocalizations using the same { locale: { name } } shape).
    let localizations = {};
    try {
      const locResp = await ascGetAll(
        `/v1/subscriptionGroups/${g.id}/subscriptionGroupLocalizations`, { limit: 200 });
      for (const d of locResp.data || []) {
        const a = d.attributes || {};
        if (a.locale && a.name) localizations[a.locale] = { name: a.name };
      }
    } catch (e) {
      console.warn(`pull group localizations(${g.attributes?.referenceName}): ${e.message}`);
    }
    groups.push({
      apple_id: g.id, // Apple-managed group ID — used by push for rename-stable lookup
      reference_name: g.attributes.referenceName,
      product_ids: groupSubs.map(s => s.product_id),
      ...(Object.keys(localizations).length ? { localizations } : {}),
    });
  }

  // Per-product per-country prices. Parallel.
  const pricesByProduct = new Map();
  const introBySubId = new Map();
  const promosBySubId = new Map();
  await Promise.all([
    ...subs.map(s => pullSubPrices(s, pricesByProduct)),
    ...subs.map(s => pullSubIntroOffer(s, introBySubId)),
    ...subs.map(s => pullSubPromotionalOffers(s, promosBySubId)),
    ...iaps.map(it => pullIapPrices(it, pricesByProduct)),
  ]);

  // Localizations + assemble products.
  const products = [];
  for (const it of iaps) {
    const locs = await fetchLocalizations(`/v2/inAppPurchases/${it.id}/inAppPurchaseLocalizations`);
    const px = pricesByProduct.get(it.product_id) || { base_usd: 0, per_country: {} };
    products.push({
      product_id: it.product_id,
      reference_name: it.reference_name,
      type: it.asc_type,
      base_price_usd: px.base_usd || 0,
      asc_prices: px.per_country,
      localizations: locs,
    });
  }
  for (const s of subs) {
    const locs = await fetchLocalizations(`/v1/subscriptions/${s.id}/subscriptionLocalizations`);
    const px = pricesByProduct.get(s.product_id) || { base_usd: 0, per_country: {} };
    const days = PERIOD_DAYS[s.subscription_period] || null;
    const intro = introBySubId.get(s.id);
    const hasOverrides = intro?.overrides && Object.keys(intro.overrides).length > 0;
    const promos = promosBySubId.get(s.id) || [];
    products.push({
      product_id: s.product_id,
      reference_name: s.reference_name,
      type: "subscription",
      subscription_period: s.subscription_period,
      ...(days != null ? { subscription_period_days: days } : {}),
      base_price_usd: px.base_usd || 0,
      asc_prices: px.per_country,
      localizations: locs,
      ...(intro?.default ? { intro_offer: intro.default } : {}),
      ...(hasOverrides ? { intro_offer_overrides: intro.overrides } : {}),
      ...(promos.length ? { promotional_offers: promos } : {}),
    });
  }

  // App-info (privacy URL).
  let app_info = null;
  try {
    const infos = await ascGet(`/v1/apps/${appId}/appInfos`, { limit: 1 });
    const appInfoId = infos.data?.[0]?.id;
    if (appInfoId) {
      const locs = await ascGetAll(`/v1/appInfos/${appInfoId}/appInfoLocalizations`, { limit: 200 });
      const enUS = locs.data.find(d => d.attributes.locale === "en-US") || locs.data[0];
      if (enUS) {
        app_info = {
          locale: enUS.attributes.locale,
          privacy_policy_url: enUS.attributes.privacyPolicyUrl || "",
        };
      }
    }
  } catch { /* not set up yet */ }

  return { app_info, subscription_groups: groups, products };
}

async function fetchLocalizations(url) {
  try {
    const r = await ascGetAll(url, { limit: 200 });
    const out = {};
    for (const d of r.data) {
      out[d.attributes.locale] = { display_name: d.attributes.name, description: d.attributes.description || "" };
    }
    return out;
  } catch { return {}; }
}

async function pullSubPrices(s, pricesByProduct) {
  try {
    const r = await ascGetAll(`/v1/subscriptions/${s.id}/prices`,
      { "include": "subscriptionPricePoint,territory", limit: 200 });
    const ppById = new Map();
    for (const inc of r.included) {
      if (inc.type === "subscriptionPricePoints") ppById.set(inc.id, inc);
      if (inc.type === "territories" && inc.attributes?.currency) ISO3_TO_CURRENCY.set(inc.id, inc.attributes.currency);
    }
    const perCountry = {};
    let baseUsd = 0;
    for (const entry of r.data) {
      const decoded = decodeAscId(entry.id) || {};
      if (String(decoded.p ?? "") !== "0") continue; // only slot p=0 = active new-subscriber price
      const iso3 = entry.relationships?.territory?.data?.id;
      const ppId = entry.relationships?.subscriptionPricePoint?.data?.id;
      const pp = ppById.get(ppId);
      if (!iso3 || !pp) continue;
      const amount = parseFloat(pp.attributes?.customerPrice);
      if (!Number.isFinite(amount)) continue;
      perCountry[iso3] = { amount, currency: ISO3_TO_CURRENCY.get(iso3) || "" };
      if (iso3 === "USA") baseUsd = amount;
    }
    pricesByProduct.set(s.product_id, { base_usd: baseUsd, per_country: perCountry });
  } catch {}
}

// Read introductory offers for a subscription, splitting them into a default
// (the most common always-on tuple) plus per-territory overrides so the pricing
// model can round-trip per-country differences.
//
// Apple's data: up to one `subscriptionIntroductoryOffer` per (sub, territory),
// each carrying its own (offerMode, duration, numberOfPeriods). Time-limited
// offers (endDate set) are skipped — push only creates always-on records.
//
// Output stored as `{ default, overrides }`:
//   default       = majority tuple (or undefined if no offers exist anywhere)
//   overrides[t]  = { mode, duration, periods } when territory's tuple ≠ default
//
// We deliberately do NOT mark "no offer in territory X" overrides — the model
// treats absence of an override as "use default everywhere the sub is available".
// To explicitly disable the offer for a country, the user sets the override to
// `null` manually (and push will leave that country empty).
async function pullSubIntroOffer(s, introBySubId) {
  let r;
  try {
    r = await ascGetAll(`/v1/subscriptions/${s.id}/introductoryOffers`,
      { include: "territory,subscriptionPricePoint", limit: 200 });
  } catch (e) {
    console.warn(`pullSubIntroOffer(${s.product_id || s.id}): ${e.message}`);
    return;
  }
  // Build pricePointId → customerPrice map from included resources. Apple uses
  // local currency in customerPrice; we treat USA's record as the canonical USD
  // amount and stamp it onto the default tuple (for PAYG/PUF round-trip).
  const ppPriceById = new Map();
  for (const inc of (r.included || [])) {
    if (inc.type !== "subscriptionPricePoints") continue;
    const amt = parseFloat(inc.attributes?.customerPrice);
    if (Number.isFinite(amt)) ppPriceById.set(inc.id, amt);
  }
  const byTerritory = new Map(); // iso3 → tuple-with-optional-price
  const counts = new Map();
  for (const d of (r.data || [])) {
    const a = d.attributes || {};
    const t = d.relationships?.territory?.data?.id;
    if (!t) continue;
    if (a.endDate) continue;
    if (!a.offerMode || !a.duration) continue;
    const periods = Number.isFinite(a.numberOfPeriods) ? a.numberOfPeriods : 1;
    const tuple = { mode: a.offerMode, duration: a.duration, periods };
    const ppId = d.relationships?.subscriptionPricePoint?.data?.id;
    if (ppId && ppPriceById.has(ppId)) tuple._localPrice = ppPriceById.get(ppId);
    byTerritory.set(t, tuple);
    const key = `${tuple.mode}|${tuple.duration}|${tuple.periods}`;
    counts.set(key, (counts.get(key) || 0) + 1);
  }
  if (!counts.size) return;
  let bestKey = null, bestCount = -1;
  for (const [key, count] of counts) {
    if (count > bestCount) { bestKey = key; bestCount = count; }
  }
  const [mode, duration, periodsStr] = bestKey.split("|");
  const defaultTuple = { mode, duration, periods: parseInt(periodsStr, 10) || 1 };
  // For PAYG/PUF default, stamp USD intro price from USA's record (its
  // customerPrice is in USD because USA's currency is USD).
  if (mode !== "FREE_TRIAL") {
    const usaTuple = byTerritory.get("USA");
    if (usaTuple && Number.isFinite(usaTuple._localPrice)) {
      defaultTuple.price_usd = usaTuple._localPrice;
    }
  }
  const overrides = {};
  for (const [t, tuple] of byTerritory) {
    const tupleClean = { mode: tuple.mode, duration: tuple.duration, periods: tuple.periods };
    if (tuple.mode !== defaultTuple.mode
        || tuple.duration !== defaultTuple.duration
        || tuple.periods !== defaultTuple.periods) {
      // Different tuple — capture as override. We don't currently capture
      // per-territory custom intro prices for PAYG/PUF overrides; the override
      // tuple gets mode/duration/periods only. Re-pushing such an override
      // requires the user to set price_usd manually.
      overrides[t] = tupleClean;
    }
  }
  introBySubId.set(s.id, { default: defaultTuple, overrides });
}

// Read promotional offers for a subscription. Each promo offer is identified by
// its `offerCode` (immutable; part of the Apple ID). Unlike intro offers, a
// single promo offer can target many territories (each with its own price-point)
// and a subscription can carry many promo offers simultaneously.
//
// Output is an array of objects suitable for push_asc.mjs to round-trip:
//   { offer_code, name, offer_mode, duration, number_of_periods,
//     base_price_usd, local_prices: { ISO3: amount } }
async function pullSubPromotionalOffers(s, promosBySubId) {
  let r;
  try {
    r = await ascGetAll(`/v1/subscriptions/${s.id}/promotionalOffers`, { limit: 200 });
  } catch (e) {
    console.warn(`pullSubPromotionalOffers(${s.product_id || s.id}): ${e.message}`);
    return;
  }
  if (!r.data?.length) return;

  const offers = [];
  for (const d of r.data) {
    const a = d.attributes || {};
    if (!a.offerCode || !a.duration || !a.offerMode) continue;

    let pricesResp;
    try {
      pricesResp = await ascGetAll(`/v1/subscriptionPromotionalOffers/${d.id}/prices`,
        { include: "subscriptionPricePoint,territory", limit: 200 });
    } catch (e) {
      console.warn(`promo offer ${a.offerCode} prices: ${e.message}`);
      continue;
    }

    const ppPriceById = new Map();
    for (const inc of (pricesResp.included || [])) {
      if (inc.type === "subscriptionPricePoints") {
        const amt = parseFloat(inc.attributes?.customerPrice);
        if (Number.isFinite(amt)) ppPriceById.set(inc.id, amt);
      }
      if (inc.type === "territories" && inc.attributes?.currency) {
        ISO3_TO_CURRENCY.set(inc.id, inc.attributes.currency);
      }
    }

    const localPrices = {};
    let basePriceUsd = 0;
    for (const p of (pricesResp.data || [])) {
      const t = p.relationships?.territory?.data?.id;
      const ppId = p.relationships?.subscriptionPricePoint?.data?.id;
      if (!t || !ppId) continue;
      const amt = ppPriceById.get(ppId);
      if (!Number.isFinite(amt)) continue;
      localPrices[t] = { amount: amt, currency: ISO3_TO_CURRENCY.get(t) || "" };
      if (t === "USA") basePriceUsd = amt;
    }

    offers.push({
      apple_id: d.id,
      offer_code: a.offerCode,
      name: a.name || a.offerCode,
      offer_mode: a.offerMode,
      duration: a.duration,
      number_of_periods: Number.isFinite(a.numberOfPeriods) ? a.numberOfPeriods : 1,
      base_price_usd: basePriceUsd,
      ...(Object.keys(localPrices).length ? { local_prices: localPrices } : {}),
    });
  }

  if (offers.length) promosBySubId.set(s.id, offers);
}

async function pullIapPrices(it, pricesByProduct) {
  const perCountry = {};
  let baseUsd = 0;
  // Apple keeps the base USD price in manualPrices and the auto-equalized rest in automaticPrices.
  const lists = await Promise.all(["manualPrices", "automaticPrices"].map(which =>
    ascGetAll(`/v1/inAppPurchasePriceSchedules/${it.id}/${which}`,
      { "include": "inAppPurchasePricePoint,territory", limit: 200 }).catch(() => null)
  ));
  for (const r of lists) {
    if (!r) continue;
    const ppById = new Map();
    for (const inc of r.included) {
      if (inc.type === "inAppPurchasePricePoints") ppById.set(inc.id, inc);
      if (inc.type === "territories" && inc.attributes?.currency) ISO3_TO_CURRENCY.set(inc.id, inc.attributes.currency);
    }
    for (const pr of r.data) {
      const iso3 = pr.relationships?.territory?.data?.id;
      const ppId = pr.relationships?.inAppPurchasePricePoint?.data?.id;
      const pp = ppById.get(ppId);
      if (!iso3 || !pp) continue;
      const amount = parseFloat(pp.attributes?.customerPrice);
      if (!Number.isFinite(amount)) continue;
      perCountry[iso3] = { amount, currency: ISO3_TO_CURRENCY.get(iso3) || "" };
      if (iso3 === "USA") baseUsd = amount;
    }
  }
  pricesByProduct.set(it.product_id, { base_usd: baseUsd, per_country: perCountry });
}

// Merge ASC pull into an existing pricing.json doc.
// - app_info / subscription_groups: replaced
// - products: replaced; base_price_usd prefers ASC value, falls back to local, then 4.99
// - tiers: per-country coefficient = local_usd / base_usd derived from asc_prices.
//   Countries with no ASC pricing fall back to whatever bucket they were in locally.
// - pricing: untouched (regen rebuilds rows from new tiers)
export async function mergeAscIntoDoc(doc, asc) {
  const localBaseById = new Map((doc.products || []).map(p => [p.product_id, p.base_price_usd]));
  const merged = { ...doc };
  if (asc.app_info) merged.app_info = { ...(doc.app_info || {}), ...asc.app_info };
  merged.subscription_groups = asc.subscription_groups;
  merged.products = asc.products.map(p => {
    let base = p.base_price_usd;
    if (!(base > 0)) base = localBaseById.get(p.product_id) || 0;
    if (!(base > 0)) base = 4.99;
    const { asc_prices, ...rest } = p;
    // Persist the actual ASC prices as local_prices — these become authoritative
    // per-country values that regen will respect (no recomputation from coef).
    const local_prices = {};
    for (const [iso3, info] of Object.entries(asc_prices || {})) {
      if (Number.isFinite(info?.amount) && info.amount > 0) {
        local_prices[iso3] = { amount: info.amount, currency: info.currency || "" };
      }
    }
    return { ...rest, base_price_usd: base, local_prices };
  });

  // Rebuild tiers: start by copying existing tier membership, then re-bucket any country
  // for which ASC has a fresher coefficient.
  //
  // FX lookup: prefer existing pricing rows (they're already accurate and persisted), but
  // fall back to a global `.pricing_cache_fx.json` so countries that previously fell out
  // of the pricing table (e.g. via an earlier truncated regen) don't get permanently lost.
  const fxByCountry = await buildFxByCountry(doc, asc);
  const countryToCoef = new Map();
  for (const [coefStr, arr] of Object.entries(doc.tiers || {})) {
    const c = parseFloat(coefStr);
    if (!Number.isFinite(c)) continue;
    for (const entry of (arr || [])) {
      const cc = typeof entry === "string" ? entry : entry?.code;
      if (cc) countryToCoef.set(cc, c);
    }
  }
  // Apple auto-equalize gives slightly different per-country ratios per product
  // (lifetime IAPs often have higher local prices than subscriptions in the same
  // country). Our model stores a single coefficient per country, so take the
  // MEDIAN derived ratio across all products that have prices — this minimises
  // total absolute error across the catalogue.
  const productsWithPrices = asc.products.filter(p => p.asc_prices && p.base_price_usd > 0 && Object.keys(p.asc_prices).length);
  const countryDerivedRatios = new Map(); // iso3 → number[]
  for (const p of productsWithPrices) {
    for (const [iso3, { amount }] of Object.entries(p.asc_prices)) {
      const fx = fxByCountry.get(iso3);
      if (!fx) continue;
      const usdEquivalent = fx === 1 ? amount : amount / fx;
      const ratio = usdEquivalent / p.base_price_usd;
      if (!Number.isFinite(ratio) || ratio <= 0) continue;
      (countryDerivedRatios.get(iso3) || countryDerivedRatios.set(iso3, []).get(iso3)).push(ratio);
    }
  }
  for (const [iso3, ratios] of countryDerivedRatios) {
    ratios.sort((a, b) => a - b);
    const median = ratios.length % 2
      ? ratios[(ratios.length - 1) / 2]
      : (ratios[ratios.length / 2 - 1] + ratios[ratios.length / 2]) / 2;
    countryToCoef.set(iso3, +median.toFixed(3));
  }
  // Re-bucket into tiers.
  const tiers = {};
  for (const [cc, coef] of countryToCoef) {
    (tiers[String(coef)] = tiers[String(coef)] || []).push(cc);
  }
  merged.tiers = tiers;
  delete merged.overrides;
  return merged;
}

function readFxFromPricing(doc) {
  const out = new Map();
  for (const rows of Object.values(doc.pricing || {})) {
    for (const r of (rows || [])) {
      if (typeof r === "object" && r.country && typeof r.fx_to_usd === "number") out.set(r.country, r.fx_to_usd);
    }
  }
  return out;
}

// Build iso3 → fx_to_usd map combining:
//   1) existing pricing rows (authoritative, already persisted),
//   2) global FX cache (`.pricing_cache_fx.json`) + currency lookups from
//      either ASC's pull data (`asc_prices[iso3].currency`) or doc.pricing rows.
// Ensures we don't drop a country just because it was missing from the previous regen.
async function buildFxByCountry(doc, asc) {
  const out = readFxFromPricing(doc);

  // Read live FX rates if cached.
  let eurRates = null;
  try {
    const fxFile = path.join(ROOT, ".pricing_cache_fx.json");
    if (existsSync(fxFile)) {
      const cache = JSON.parse(await fs.readFile(fxFile, "utf8"));
      eurRates = cache.rates || null;
    }
  } catch {}
  if (!eurRates) return out;
  const usdEur = 1.0 / (eurRates.USD || 1.16);

  // Currency-by-iso3 lookup: merge sources.
  const currencyByIso3 = new Map();
  for (const rows of Object.values(doc.pricing || {})) {
    for (const r of (rows || [])) {
      if (r?.country && r?.currency) currencyByIso3.set(r.country, r.currency);
    }
  }
  for (const p of (asc?.products || [])) {
    for (const [iso3, info] of Object.entries(p.asc_prices || {})) {
      if (info?.currency && !currencyByIso3.has(iso3)) currencyByIso3.set(iso3, info.currency);
    }
  }

  for (const [iso3, currency] of currencyByIso3) {
    if (out.has(iso3)) continue; // already have fx from pricing rows
    if (currency === "USD") out.set(iso3, 1.0);
    else if (eurRates[currency]) out.set(iso3, eurRates[currency] / (eurRates.USD || 1.16));
    // else: unknown currency, can't compute — country will fall through, but we tried.
  }
  return out;
}

export function diffDocs(current, merged) {
  const before = new Map((current.products || []).map(p => [p.product_id, p]));
  const after = new Map((merged.products || []).map(p => [p.product_id, p]));
  const added = [];
  const removed = [];
  const changed = [];
  for (const [pid, p] of after) {
    if (!before.has(pid)) added.push({ product_id: pid, type: p.type, reference_name: p.reference_name });
  }
  for (const [pid, p] of before) {
    if (!after.has(pid)) removed.push({ product_id: pid, type: p.type, reference_name: p.reference_name });
  }
  for (const [pid, a] of after) {
    const b = before.get(pid);
    if (!b) continue;
    const fieldChanges = [];
    if (a.reference_name !== b.reference_name) fieldChanges.push(["reference_name", b.reference_name, a.reference_name]);
    if (a.type !== b.type) fieldChanges.push(["type", b.type, a.type]);
    if (a.subscription_period !== b.subscription_period) fieldChanges.push(["subscription_period", b.subscription_period, a.subscription_period]);
    const bLocCount = Object.keys(b.localizations || {}).length;
    const aLocCount = Object.keys(a.localizations || {}).length;
    if (bLocCount !== aLocCount) fieldChanges.push(["localizations.count", bLocCount, aLocCount]);
    const bIntro = b.intro_offer ? `${b.intro_offer.mode}/${b.intro_offer.duration}/${b.intro_offer.periods || 1}` : "(none)";
    const aIntro = a.intro_offer ? `${a.intro_offer.mode}/${a.intro_offer.duration}/${a.intro_offer.periods || 1}` : "(none)";
    if (bIntro !== aIntro) fieldChanges.push(["intro_offer", bIntro, aIntro]);
    const bOvCount = Object.keys(b.intro_offer_overrides || {}).length;
    const aOvCount = Object.keys(a.intro_offer_overrides || {}).length;
    if (bOvCount !== aOvCount) fieldChanges.push(["intro_offer_overrides.count", bOvCount, aOvCount]);
    const bPromoCount = (b.promotional_offers || []).length;
    const aPromoCount = (a.promotional_offers || []).length;
    if (bPromoCount !== aPromoCount) fieldChanges.push(["promotional_offers.count", bPromoCount, aPromoCount]);
    if (fieldChanges.length) changed.push({ product_id: pid, changes: fieldChanges });
  }
  let appInfoChange = null;
  const aInfo = merged.app_info || {};
  const bInfo = current.app_info || {};
  if (aInfo.privacy_policy_url !== bInfo.privacy_policy_url || aInfo.locale !== bInfo.locale) {
    appInfoChange = { before: bInfo, after: aInfo };
  }
  const beforeGroups = (current.subscription_groups || []).map(g => g.reference_name).sort();
  const afterGroups = (merged.subscription_groups || []).map(g => g.reference_name).sort();
  const groupsChanged = JSON.stringify(beforeGroups) !== JSON.stringify(afterGroups);
  return { added, removed, changed, appInfoChange, groupsChanged };
}
