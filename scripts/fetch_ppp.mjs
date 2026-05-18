#!/usr/bin/env node
// Fetch World Bank PPP conversion factor (PA.NUS.PPP) for every country and convert
// to a tier coefficient: ppp_coef = PPP_LCU_per_intl$ / FX_LCU_per_USD.
//
// Interpretation: if a country's PPP factor says $1-equivalent costs 30 LCU but the
// nominal FX is 90 LCU/USD, then locals get the same purchasing power with a USD
// price ~33% of what we charge in the US. That's the coefficient.
//
// Caches to .pricing_cache_ppp.json. Source: World Bank Open Data API (free, no auth).

import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
const CACHE = path.join(ROOT, ".pricing_cache_ppp.json");

// Use the most recent year that has good coverage. WB lags ~1-2 years.
const PPP_INDICATOR = "PA.NUS.PPP";
const FX_INDICATOR = "PA.NUS.FCRF"; // official exchange rate, LCU per USD

async function wbFetch(indicator, year) {
  const url = `https://api.worldbank.org/v2/country/all/indicator/${indicator}?format=json&date=${year}&per_page=400`;
  const res = await fetch(url);
  if (!res.ok) throw new Error(`World Bank API ${indicator} ${year} → ${res.status}`);
  const [, data] = await res.json();
  const out = new Map();
  for (const row of (data || [])) {
    if (row.value == null) continue;
    out.set(row.countryiso3code, { value: row.value, date: row.date, country: row.country?.value });
  }
  return out;
}

async function tryYears(indicator) {
  // Latest available — WB lags 1-2 years; try 2023 → 2022 → 2021.
  for (const y of ["2024", "2023", "2022", "2021"]) {
    const m = await wbFetch(indicator, y);
    if (m.size > 0) return { year: y, data: m };
  }
  throw new Error(`No data for indicator ${indicator}`);
}

async function main() {
  console.log("Fetching World Bank PPP + FX rates…");
  const ppp = await tryYears(PPP_INDICATOR);
  console.log(`  PPP (${PPP_INDICATOR}) ${ppp.year}: ${ppp.data.size} countries`);
  const fx = await tryYears(FX_INDICATOR);
  console.log(`  FX  (${FX_INDICATOR}) ${fx.year}: ${fx.data.size} countries`);

  const coefs = {};
  for (const [iso3, { value: pppLcu, country }] of ppp.data) {
    const fxRec = fx.data.get(iso3);
    if (!fxRec) continue;
    const fxLcu = fxRec.value;
    if (!Number.isFinite(pppLcu) || !Number.isFinite(fxLcu) || fxLcu <= 0) continue;
    const coef = pppLcu / fxLcu;
    coefs[iso3] = {
      coefficient: +coef.toFixed(3),
      ppp_lcu: pppLcu,
      fx_lcu: fxLcu,
      country,
    };
  }

  const out = {
    _source: "World Bank Open Data — PA.NUS.PPP / PA.NUS.FCRF",
    _ppp_year: ppp.year,
    _fx_year: fx.year,
    _fetched: new Date().toISOString().slice(0, 10),
    _formula: "coefficient = PPP_LCU_per_intl$ / FX_LCU_per_USD",
    countries: coefs,
  };
  await fs.writeFile(CACHE, JSON.stringify(out, null, 2) + "\n", "utf8");
  console.log(`\n✓ Saved ${path.relative(ROOT, CACHE)} — ${Object.keys(coefs).length} countries with PPP coefficient`);
  console.log(`\nSamples:`);
  for (const cc of ["USA", "DEU", "JPN", "RUS", "IND", "BRA", "TUR", "KAZ", "EGY"]) {
    if (coefs[cc]) console.log(`  ${cc}  ${coefs[cc].country.padEnd(22)} coef=${coefs[cc].coefficient}`);
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch(e => { console.error(`fetch_ppp failed: ${e.message}`); process.exit(1); });
}
