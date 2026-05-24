#!/usr/bin/env node
// Regenerate per-country prices in apps/<bundle>/pricing.json from `tiers` (group
// membership). Per-product `local_prices` (if set) take precedence over the
// formula-derived value for that cell.
//
// Edit ONLY `tiers` in pricing.json; the `pricing` section is
// recomputed every run. name_ru / name_en / currency are preserved from the
// existing row metadata.
//
// FX: fawazahmed0/exchange-api (24h cache → .pricing_cache_fx.json)
// Tiers: Apple ASC price catalog (30d cache → .pricing_cache_tiers.json,
//        auto-fetched via fetch_apple_tiers.mjs on first run)

import fs from "node:fs/promises";
import { existsSync, statSync, readFileSync } from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");

const FX_CACHE = path.join(ROOT, ".pricing_cache_fx.json");
const TIERS_CACHE = path.join(ROOT, ".pricing_cache_tiers.json");
const FX_TTL_MS = 24 * 3600 * 1000;
const TIERS_TTL_MS = 30 * 24 * 3600 * 1000;

const ZERO_DECIMAL = new Set([
  "BHD","BIF","CLP","CVE","DJF","GNF","HUF","IDR","IRR","ISK","JPY","KHR",
  "KMF","KRW","KZT","LAK","LYD","MGA","MNT","NGN","OMR","PYG","RWF","TND",
  "TWD","UGX","UYI","VND","VUV","XAF","XCD","XOF","XPF",
]);

const KEY_ORDER = [
  "app_id", "bundle_id",
  "_doc", "_sources", "_last_regenerated",
  "app_info", "review_screenshot", "subscription_groups",
  "products",
  "tiers",
  "pricing",
];

function resolvePricingPath() {
  let bundle = "";
  const args = process.argv.slice(2);
  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--app" && args[i + 1]) { bundle = args[i + 1]; break; }
  }
  if (!bundle) {
    const f = path.join(ROOT, ".current-app");
    if (existsSync(f)) {
      try { bundle = readFileSync(f, "utf8").trim(); } catch {}
    }
  }
  if (!bundle) throw new Error(".current-app missing and no --app <bundle> passed");
  return path.join(ROOT, "apps", bundle, "pricing.json");
}

async function ensureTiersCache() {
  let needRefresh = false;
  if (!existsSync(TIERS_CACHE)) { needRefresh = true; console.log("Apple tier cache missing — fetching (~30s)…"); }
  else if (Date.now() - statSync(TIERS_CACHE).mtimeMs > TIERS_TTL_MS) { needRefresh = true; console.log("Apple tier cache >30d old — refreshing (~30s)…"); }
  if (!needRefresh) return;
  await new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [path.join(__dirname, "fetch_apple_tiers.mjs"), "--force"],
      { cwd: ROOT, stdio: "inherit" });
    child.on("close", code => code === 0 ? resolve() : reject(new Error(`fetch_apple_tiers exited ${code}`)));
  });
}

async function fetchFx() {
  if (existsSync(FX_CACHE)) {
    const age = Date.now() - statSync(FX_CACHE).mtimeMs;
    if (age < FX_TTL_MS) return JSON.parse(await fs.readFile(FX_CACHE, "utf8"));
    console.log(`FX cache is ${(age / 3600_000).toFixed(1)}h old — refreshing`);
  }
  const urls = [
    "https://cdn.jsdelivr.net/npm/@fawazahmed0/currency-api@latest/v1/currencies/eur.json",
    "https://latest.currency-api.pages.dev/v1/currencies/eur.json",
  ];
  for (const url of urls) {
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(30_000) });
      if (!res.ok) continue;
      const data = await res.json();
      const eur = data.eur || {};
      const rates = { EUR: 1.0 };
      for (const [k, v] of Object.entries(eur)) {
        if (typeof v === "number") rates[k.toUpperCase()] = v;
      }
      const cached = { date: data.date, rates };
      await fs.writeFile(FX_CACHE, JSON.stringify(cached));
      console.log(`Fetched ${Object.keys(rates).length} FX rates from ${new URL(url).host}`);
      return cached;
    } catch (e) {
      console.log(`  Failed ${url}: ${e.message}`);
    }
  }
  if (existsSync(FX_CACHE)) {
    console.log("All FX endpoints failed — using stale cache");
    return JSON.parse(await fs.readFile(FX_CACHE, "utf8"));
  }
  throw new Error("All FX endpoints failed and no cache");
}

function intTailPriority(value) {
  const s = String(Math.round(value));
  if (s.length >= 4 && s.endsWith("9999")) return 0;
  if (s.length >= 3 && s.endsWith("999"))  return 0;
  if (s.length >= 2 && s.endsWith("99"))   return 0;
  if (s.length >= 4 && s.endsWith("9990")) return 1;
  if (s.length >= 4 && s.endsWith("9900")) return 1;
  if (s.length >= 3 && s.endsWith("990"))  return 1;
  if (s.length >= 3 && s.endsWith("900"))  return 1;
  if (s.endsWith("9"))                     return 2;
  if (s.length >= 2 && s.endsWith("90"))   return 2;
  return 4;
}

function charmPriority(price, currency) {
  if (ZERO_DECIMAL.has(currency)) return intTailPriority(price);
  const cents = Math.round((price - Math.trunc(price)) * 100);
  if (cents === 99) return 0;
  if (cents === 95) return 1;
  if (cents === 49) return 2;
  if (cents === 79) return 3;
  if (cents === 89 || cents === 29) return 3;
  if (cents === 0) return intTailPriority(price);
  return 4;
}

function snapToTier(amount, currency, appleTiers) {
  const tiers = appleTiers[currency];
  if (!tiers || !tiers.length) {
    return ZERO_DECIMAL.has(currency) ? Math.round(amount) : Math.round(amount * 100) / 100;
  }
  const tol = Math.max(amount * 0.08, 0.01);
  const near = tiers.filter(t => Math.abs(t - amount) <= tol);
  if (!near.length) {
    let best = tiers[0], bestDelta = Math.abs(tiers[0] - amount);
    for (const t of tiers) {
      const d = Math.abs(t - amount);
      if (d < bestDelta) { best = t; bestDelta = d; }
    }
    return best;
  }
  // (charm priority, distance) — best charm first, closer wins among same priority
  near.sort((a, b) => {
    const pa = charmPriority(a, currency);
    const pb = charmPriority(b, currency);
    if (pa !== pb) return pa - pb;
    return Math.abs(a - amount) - Math.abs(b - amount);
  });
  return near[0];
}

function fmtLocal(amount, currency) {
  return ZERO_DECIMAL.has(currency)
    ? `${Math.round(amount)} ${currency}`
    : `${amount.toFixed(2)} ${currency}`;
}

function productSlug(pid) {
  // Mirror pricing_ui.html: virtual promo product "<parent>#<code>" becomes
  // "<parent_slug>#<code>" so it gets its own column key in the rebuilt grid.
  const hash = pid.indexOf("#");
  if (hash >= 0) {
    const parent = pid.slice(0, hash);
    const code = pid.slice(hash + 1);
    const dot = parent.lastIndexOf(".");
    const parentSlug = dot >= 0 ? parent.slice(dot + 1) : parent;
    return `${parentSlug}#${code}`;
  }
  const i = pid.lastIndexOf(".");
  return i >= 0 ? pid.slice(i + 1) : pid;
}

export async function regen({ pricingPath } = {}) {
  pricingPath ||= resolvePricingPath();
  if (!existsSync(pricingPath)) throw new Error(`${pricingPath} not found`);

  await ensureTiersCache();
  const appleTiers = existsSync(TIERS_CACHE) ? JSON.parse(await fs.readFile(TIERS_CACHE, "utf8")) : {};
  if (!Object.keys(appleTiers).length) console.warn("⚠️  .pricing_cache_tiers.json empty — pricing won't snap to real tiers");

  const fxData = await fetchFx();
  const EUR_RATES = fxData.rates;
  const USD_EUR = 1.0 / (EUR_RATES.USD || 1.16);
  const usdTo = (amount, currency) => {
    if (currency === "USD") return amount;
    if (!EUR_RATES[currency]) return amount;
    return amount * USD_EUR * EUR_RATES[currency];
  };

  const doc = JSON.parse(await fs.readFile(pricingPath, "utf8"));

  // Resolve coefficient per country: every country is a member of exactly one tier
  // bucket; the bucket's key (parsed as float) is the coefficient.
  const countryToCoef = {};
  for (const [tierStr, entries] of Object.entries(doc.tiers || {})) {
    const coef = parseFloat(tierStr);
    if (!Number.isFinite(coef)) continue;
    for (const entry of (entries || [])) {
      const cc = typeof entry === "string" ? entry : entry?.code;
      if (cc) countryToCoef[cc] = coef;
    }
  }

  // Per-product base price → column key (last segment after final dot).
  // local_prices (per-product, per-country) take precedence over the coefficient
  // formula — used to faithfully reflect ASC-pulled prices that don't align with
  // any single coefficient.
  const products = doc.products || [];
  const baseByKey = {};
  const localPricesByKey = {}; // slug → { iso3: { amount, currency } }
  // Index promo offers as virtual products so they get pricing columns and
  // their local_prices get recomputed from base × coef × fx + tier snap —
  // same path regular products use. Otherwise push_asc.mjs would see empty
  // promo.local_prices and fall back to Apple's auto-equalize (which ignores
  // our coefficients and produces different prices than the UI shows).
  // Key format: "<parent_slug>#<offer_code>" (must match pricing_ui.html).
  const promoKeyToOffer = new Map(); // virtual key → { parentPid, offerCode, offerObj }
  for (const p of products) {
    const k = productSlug(p.product_id);
    baseByKey[k] = p.base_price_usd;
    localPricesByKey[k] = p.local_prices || {};
    if (Array.isArray(p.promotional_offers)) {
      for (const o of p.promotional_offers) {
        if (!o?.offer_code) continue;
        const vKey = `${k}#${o.offer_code}`;
        baseByKey[vKey] = Number(o.base_price_usd) || 0;
        localPricesByKey[vKey] = o.local_prices || {};
        promoKeyToOffer.set(vKey, { parentPid: p.product_id, offerCode: o.offer_code, offerObj: o });
      }
    }
  }

  // Walk current pricing rows, regenerate per-country.
  const pricingIn = doc.pricing || {};
  let legacyRows = {};
  let regions = pricingIn;
  if (Array.isArray(pricingIn)) {
    legacyRows = Object.fromEntries(pricingIn.map(r => [r.country, r]));
    regions = { "Все страны": pricingIn.map(r => r.country) };
  } else {
    for (const rows of Object.values(pricingIn)) {
      for (const r of (rows || [])) {
        if (typeof r === "object" && r.country) legacyRows[r.country] = r;
      }
    }
  }

  // Backfill missing rows: any country in tiers/local_prices that isn't in the existing
  // pricing skeleton needs to be added — otherwise it gets dropped permanently across
  // subsequent regens. Source metadata from the default preset (full Apple catalog).
  const knownInPricing = new Set(Object.keys(legacyRows));
  const allKnownCountries = new Set([
    ...Object.keys(countryToCoef),
    ...products.flatMap(p => Object.keys(p.local_prices || {})),
  ]);
  const missing = [...allKnownCountries].filter(cc => !knownInPricing.has(cc));
  if (missing.length) {
    // Pool metadata from EVERY preset — the active default may be partial (saved
    // from a previous truncated state), but any one of the seed presets has full
    // 175-country coverage. First hit wins.
    const metaByCountry = new Map();
    try {
      const presetDir = path.join(ROOT, "presets");
      if (existsSync(presetDir)) {
        const { readdirSync } = await import("node:fs");
        for (const f of readdirSync(presetDir)) {
          if (!f.endsWith(".json")) continue;
          try {
            const p = JSON.parse(readFileSync(path.join(presetDir, f), "utf8"));
            for (const c of (p.countries || [])) {
              if (c.country && !metaByCountry.has(c.country)) metaByCountry.set(c.country, c);
            }
          } catch {}
        }
      }
    } catch {}
    // Currency fallback: pull's local_prices entries carry it per-country.
    const currencyByCountry = new Map();
    for (const p of products) {
      for (const [cc, info] of Object.entries(p.local_prices || {})) {
        if (info?.currency && !currencyByCountry.has(cc)) currencyByCountry.set(cc, info.currency);
      }
    }
    for (const cc of missing) {
      const meta = metaByCountry.get(cc);
      const currency = meta?.currency || currencyByCountry.get(cc) || "USD";
      legacyRows[cc] = {
        country: cc,
        iso2: meta?.iso2 || "",
        name_ru: meta?.name_ru || cc,
        name_en: meta?.name_en || cc,
        currency,
      };
      const region = meta?.region || "Прочее";
      if (!regions[region]) regions[region] = [];
      regions[region] = [...regions[region], cc];
    }
  }

  const unassigned = [];
  const newPricing = {};
  // Mirror every computed per-country price back into products[].local_prices so
  // push_asc.mjs (which reads local_prices for overrides) sends exactly what the
  // UI shows. Without this, push would only send base_price_usd and rely on
  // Apple's auto-equalization, which doesn't match our coefficient formula.
  const computedLocalPrices = {};
  for (const k of Object.keys(baseByKey)) computedLocalPrices[k] = {};
  for (const [region, rows] of Object.entries(regions)) {
    const out = [];
    for (const r of (rows || [])) {
      const cc = typeof r === "string" ? r : r.country;
      const old = typeof r === "string" ? (legacyRows[cc] || {}) : r;
      if (!(cc in countryToCoef)) { unassigned.push(cc); continue; }
      const coef = countryToCoef[cc];
      const curr = old.currency || "USD";

      let fxToUsd;
      if (curr === "USD") fxToUsd = 1.0;
      else if (curr in EUR_RATES) fxToUsd = EUR_RATES[curr] / (EUR_RATES.USD || 1.16);
      else fxToUsd = 1.0;

      const row = {
        country: cc,
        iso2: old.iso2 || "",
        name_ru: old.name_ru || "",
        name_en: old.name_en || "",
        currency: curr,
        fx_to_usd: Math.round(fxToUsd * 10000) / 10000,
        coefficient: coef,
      };
      for (const [key, base] of Object.entries(baseByKey)) {
        // Prefer explicit per-country local_price if present; else compute from coef.
        const fixedPrice = localPricesByKey[key]?.[cc];
        let tierLocal;
        if (fixedPrice && Number.isFinite(fixedPrice.amount) && fixedPrice.amount > 0) {
          tierLocal = fixedPrice.amount;
        } else {
          const rawLocal = usdTo(base * coef, curr);
          tierLocal = snapToTier(rawLocal, curr, appleTiers);
        }
        const usdEquiv = curr === "USD" ? tierLocal : tierLocal / (USD_EUR * (EUR_RATES[curr] || 1.0));
        row[key] = {
          usd: Math.round(usdEquiv * 100) / 100,
          local: fmtLocal(tierLocal, curr),
        };
        if (Number.isFinite(tierLocal) && tierLocal > 0) {
          computedLocalPrices[key][cc] = { amount: tierLocal, currency: curr };
        }
      }
      out.push(row);
    }
    newPricing[region] = out;
  }

  doc.pricing = newPricing;
  for (const p of products) {
    const k = productSlug(p.product_id);
    p.local_prices = computedLocalPrices[k] || {};
    // Mirror promo offers too — same as regular products, so push sends the
    // exact prices the UI computed (not Apple's auto-equalize approximation).
    if (Array.isArray(p.promotional_offers)) {
      for (const o of p.promotional_offers) {
        if (!o?.offer_code) continue;
        const vKey = `${k}#${o.offer_code}`;
        if (computedLocalPrices[vKey]) o.local_prices = computedLocalPrices[vKey];
      }
    }
  }
  doc._last_regenerated = new Date().toISOString().slice(0, 10);
  doc._sources = [
    `FX: fawazahmed0/exchange-api (live, snapshot ${fxData.date || "?"})`,
    "Tiers: Apple App Store Connect price-point catalog (per currency)",
    "Coefficients: tiers{} in this file (group countries by pricing class)",
  ];

  // Enforce top-level key order so diffs stay readable.
  const ordered = {};
  for (const k of KEY_ORDER) if (k in doc) ordered[k] = doc[k];
  for (const k of Object.keys(doc)) if (!(k in ordered)) ordered[k] = doc[k];

  await fs.writeFile(pricingPath, JSON.stringify(ordered, null, 2) + "\n", "utf8");

  return { doc: ordered, unassigned, total: Object.values(newPricing).reduce((s, rs) => s + rs.length, 0), fxDate: fxData.date };
}

// CLI entry point
if (import.meta.url === `file://${process.argv[1]}`) {
  regen().then(({ doc, unassigned, total, fxDate }) => {
    const regionCounts = Object.entries(doc.pricing).map(([r, rs]) => `  ${r}: ${rs.length}`).join("\n");
    console.log(`\nRegenerated ${total} country rows across ${Object.keys(doc.pricing).length} regions.\n${regionCounts}`);
    if (unassigned.length) {
      console.log(`\n⚠️  ${unassigned.length} countries missing from tiers — dropped:\n    ${unassigned.join(" ")}`);
    }
    console.log(`\nFX date: ${fxDate}`);
    // Samples
    const samples = [
      ["США и Канада", ["USA", "CAN"]],
      ["Европа", ["DEU", "CHE", "GBR"]],
      ["Азиатско-Тихоокеанский регион", ["JPN", "KOR", "IND", "HKG"]],
      ["Африка, Ближний Восток и Индия", ["IND", "ARE", "SAU", "EGY"]],
    ];
    const keys = (doc.products || []).map(p => productSlug(p.product_id));
    if (keys.length) {
      console.log("\nSamples (charming in local currency):");
      for (const [region, want] of samples) {
        const rows = doc.pricing[region];
        if (!rows) continue;
        for (const cc of want) {
          const r = rows.find(x => x.country === cc);
          if (r) {
            const parts = keys.filter(k => r[k]).map(k => `${k}=${r[k].local}`);
            console.log(`  ${cc.padEnd(4)} ${(r.name_ru || "").padEnd(22)} ${parts.join(" ")}`);
          }
        }
      }
    }
  }).catch(e => { console.error(`regen failed: ${e.message}`); process.exit(1); });
}
