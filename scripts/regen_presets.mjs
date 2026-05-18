#!/usr/bin/env node
// Rebuild data-driven presets (world-bank-ppp, big-mac-hybrid) from their cache files.
// Coverage strategy:
//   world-bank-ppp:  WB PPP for what it covers → iosdevmax explicit tiers for the rest →
//                    iosdevmax _default_coefficient for the remaining unknowns.
//   big-mac-hybrid:  Big Mac Index → WB PPP → iosdevmax explicit → iosdevmax default.
//
// All three cache files must exist (run fetch_ppp.mjs / fetch_bigmac.mjs /
// fetch_iosdevmax.mjs first, or just `node regen_presets.mjs` which auto-runs them).

import fs from "node:fs/promises";
import path from "node:path";
import { existsSync } from "node:fs";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
const PRESETS = path.join(ROOT, "presets");

const CACHES = {
  ppp: path.join(ROOT, ".pricing_cache_ppp.json"),
  bigmac: path.join(ROOT, ".pricing_cache_bigmac.json"),
  iosdevmax: path.join(ROOT, ".pricing_cache_iosdevmax.json"),
};
const FETCHERS = {
  ppp: "fetch_ppp.mjs",
  bigmac: "fetch_bigmac.mjs",
  iosdevmax: "fetch_iosdevmax.mjs",
};

async function ensureCache(key) {
  if (existsSync(CACHES[key])) return;
  console.log(`Cache missing — running ${FETCHERS[key]}…`);
  await new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [path.join(__dirname, FETCHERS[key])], { stdio: "inherit", cwd: ROOT });
    child.on("close", code => code === 0 ? resolve() : reject(new Error(`${FETCHERS[key]} exit ${code}`)));
  });
}

function bucketize(countries, coefByIso3) {
  // Build tiers: {coefStr: [iso3, ...]}. Keep keys as the numeric value (no padding/format).
  const tiers = {};
  for (const c of countries) {
    const coef = coefByIso3.get(c.country);
    if (!Number.isFinite(coef)) continue;
    const key = String(coef);
    (tiers[key] = tiers[key] || []).push(c.country);
  }
  return tiers;
}

async function loadCountries() {
  // Source of truth for the 175 Apple territories — read from whichever seed preset
  // has full coverage (world-bank-ppp is the canonical one shipped with the repo).
  for (const candidate of ["world-bank-ppp.json", "big-mac-hybrid.json"]) {
    try {
      const p = JSON.parse(await fs.readFile(path.join(PRESETS, candidate), "utf8"));
      if (Array.isArray(p.countries) && p.countries.length) return p.countries;
    } catch {}
  }
  throw new Error("no preset with countries[] found in presets/");
}

async function main() {
  await ensureCache("ppp");
  await ensureCache("bigmac");
  await ensureCache("iosdevmax");
  const countries = await loadCountries();
  const wbPpp = JSON.parse(await fs.readFile(CACHES.ppp, "utf8")).countries || {};
  const bm = JSON.parse(await fs.readFile(CACHES.bigmac, "utf8")).countries || {};
  const ios = JSON.parse(await fs.readFile(CACHES.iosdevmax, "utf8"));
  const iosCountries = ios.countries || {};
  const iosDefault = ios._default_coefficient ?? 0.6;

  function withFallbacks(primary) {
    const out = new Map();
    let primaryHits = 0, wbHits = 0, iosHits = 0, defaultHits = 0;
    for (const c of countries) {
      const iso3 = c.country;
      if (primary && primary[iso3]?.coefficient > 0) { out.set(iso3, +primary[iso3].coefficient.toFixed(3)); primaryHits++; continue; }
      if (primary !== wbPpp && wbPpp[iso3]?.coefficient > 0) { out.set(iso3, +wbPpp[iso3].coefficient.toFixed(3)); wbHits++; continue; }
      if (iosCountries[iso3]?.coefficient > 0) { out.set(iso3, iosCountries[iso3].coefficient); iosHits++; continue; }
      out.set(iso3, iosDefault); defaultHits++;
    }
    return { coefs: out, primaryHits, wbHits, iosHits, defaultHits };
  }

  // Rebuild WB PPP preset (primary = WB)
  {
    const r = withFallbacks(wbPpp);
    const tiers = bucketize(countries, r.coefs);
    const preset = {
      name: "World Bank PPP (raw)",
      description: `WB PA.NUS.PPP / PA.NUS.FCRF (latest available) with iosdevmax fallback for ${r.iosHits + r.defaultHits} countries WB doesn't cover (microstates, sanctioned, Taiwan).`,
      countries, tiers,
    };
    await fs.writeFile(path.join(PRESETS, "world-bank-ppp.json"), JSON.stringify(preset, null, 2) + "\n");
    console.log(`world-bank-ppp.json: WB=${r.primaryHits} | iosdevmax_explicit=${r.iosHits} | iosdevmax_default=${r.defaultHits} → ${countries.length} total in ${Object.keys(tiers).length} tier buckets`);
  }

  // Rebuild Big Mac preset (primary = BigMac → WB → iosdevmax)
  {
    const r = withFallbacks(bm);
    const tiers = bucketize(countries, r.coefs);
    const preset = {
      name: "Big Mac + PPP fallback",
      description: `Big Mac Index where available (${r.primaryHits}), WB PPP fallback (${r.wbHits}), iosdevmax fallback (${r.iosHits + r.defaultHits}).`,
      countries, tiers,
    };
    await fs.writeFile(path.join(PRESETS, "big-mac-hybrid.json"), JSON.stringify(preset, null, 2) + "\n");
    console.log(`big-mac-hybrid.json: BigMac=${r.primaryHits} | WB=${r.wbHits} | iosdevmax_explicit=${r.iosHits} | iosdevmax_default=${r.defaultHits} → ${countries.length} total in ${Object.keys(tiers).length} tier buckets`);
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch(e => { console.error(`regen_presets failed: ${e.message}`); process.exit(1); });
}
