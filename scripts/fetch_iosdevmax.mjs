#!/usr/bin/env node
// Fetch iosdevmax/ppp-pricing tier list (curated PPP-style tiers, iso2 codes).
// Used as a fallback for countries missing from World Bank PA.NUS.PPP — small
// dependencies (Anguilla, BVI, Kosovo, ...), sanctioned/unstable (Afghanistan,
// Venezuela, ...), and Taiwan (which WB doesn't publish).
//
// Output: .pricing_cache_iosdevmax.json
//   { _default_coefficient, countries: { iso3: { coefficient, iso2 } } }

import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
const CACHE = path.join(ROOT, ".pricing_cache_iosdevmax.json");
const SOURCE = "https://raw.githubusercontent.com/iosdevmax/ppp-pricing/main/ppp_tiers.json";

// iso2 → iso3 mapping — for our 175 Apple territories. Built from the active preset
// at runtime (whichever preset has full country list).
async function loadIso2ToIso3() {
  // Prefer any preset that has `countries` populated.
  const presetsDir = path.join(ROOT, "presets");
  try {
    for (const f of await fs.readdir(presetsDir)) {
      if (!f.endsWith(".json")) continue;
      const p = JSON.parse(await fs.readFile(path.join(presetsDir, f), "utf8"));
      if (Array.isArray(p.countries) && p.countries.length) {
        return new Map(p.countries.map(c => [c.iso2, c.country]));
      }
    }
  } catch {}
  throw new Error("no preset with countries[] found — can't map iso2 → iso3");
}

async function main() {
  console.log("Fetching iosdevmax/ppp-pricing tier list…");
  const res = await fetch(SOURCE);
  if (!res.ok) throw new Error(`fetch ${res.status}`);
  const data = await res.json();
  const iso2ToIso3 = await loadIso2ToIso3();
  const countries = {};
  for (const [tier, info] of Object.entries(data.tiers || {})) {
    const coef = parseFloat(tier);
    if (!Number.isFinite(coef)) continue;
    for (const iso2 of (info.countries || [])) {
      const iso3 = iso2ToIso3.get(iso2);
      if (iso3) countries[iso3] = { coefficient: coef, iso2 };
    }
  }
  const out = {
    _source: "iosdevmax/ppp-pricing (ppp_tiers.json)",
    _default_coefficient: data._default_coefficient ?? 0.6,
    _fetched: new Date().toISOString().slice(0, 10),
    countries,
  };
  await fs.writeFile(CACHE, JSON.stringify(out, null, 2) + "\n", "utf8");
  console.log(`✓ Saved ${path.relative(ROOT, CACHE)} — ${Object.keys(countries).length} countries explicit, default=${out._default_coefficient} for the rest`);
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch(e => { console.error(`fetch_iosdevmax failed: ${e.message}`); process.exit(1); });
}
