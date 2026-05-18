#!/usr/bin/env node
// Fetch The Economist's Big Mac Index and convert to a per-country tier coefficient.
//
// Big Mac PPP idea: same product everywhere, so its local price ÷ US price gives an
// implied PPP. We compute coefficient = local_price (in USD at nominal FX) / US_price.
// (The CSV's `dollar_price` column already does the FX conversion.)
//
// Source: TheEconomist/big-mac-data on GitHub (CSV, public).
// Output: .pricing_cache_bigmac.json

import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
const CACHE = path.join(ROOT, ".pricing_cache_bigmac.json");
const CSV_URL = "https://raw.githubusercontent.com/TheEconomist/big-mac-data/master/output-data/big-mac-full-index.csv";

function parseCsv(text) {
  const lines = text.trim().split(/\r?\n/);
  const header = lines[0].split(",");
  const rows = [];
  for (let i = 1; i < lines.length; i++) {
    const cells = lines[i].split(",");
    if (cells.length !== header.length) continue;
    const obj = {};
    for (let j = 0; j < header.length; j++) obj[header[j]] = cells[j];
    rows.push(obj);
  }
  return rows;
}

async function main() {
  console.log("Fetching Big Mac Index from TheEconomist…");
  const res = await fetch(CSV_URL);
  if (!res.ok) throw new Error(`CSV fetch ${res.status}`);
  const csv = await res.text();
  const rows = parseCsv(csv);

  // Latest snapshot date.
  const dates = [...new Set(rows.map(r => r.date))].sort();
  const latest = dates[dates.length - 1];
  const latestRows = rows.filter(r => r.date === latest);
  console.log(`  ${rows.length} rows, ${dates.length} snapshots, latest = ${latest}, countries = ${latestRows.length}`);

  // US baseline.
  const usa = latestRows.find(r => r.iso_a3 === "USA");
  if (!usa) throw new Error("USA row missing from latest snapshot");
  const usPrice = parseFloat(usa.dollar_price);
  if (!Number.isFinite(usPrice) || usPrice <= 0) throw new Error("USA dollar_price invalid");

  const coefs = {};
  for (const r of latestRows) {
    const iso3 = r.iso_a3;
    const dollarPrice = parseFloat(r.dollar_price);
    if (!Number.isFinite(dollarPrice) || dollarPrice <= 0) continue;
    coefs[iso3] = {
      coefficient: +(dollarPrice / usPrice).toFixed(3),
      local_price: parseFloat(r.local_price),
      dollar_price: dollarPrice,
      currency_code: r.currency_code,
      country: r.name,
    };
  }

  const out = {
    _source: "TheEconomist/big-mac-data (output-data/big-mac-full-index.csv)",
    _snapshot_date: latest,
    _fetched: new Date().toISOString().slice(0, 10),
    _formula: "coefficient = country_dollar_price / usa_dollar_price",
    _usa_dollar_price: usPrice,
    countries: coefs,
  };
  await fs.writeFile(CACHE, JSON.stringify(out, null, 2) + "\n", "utf8");
  console.log(`\n✓ Saved ${path.relative(ROOT, CACHE)} — ${Object.keys(coefs).length} countries`);
  console.log("\nSamples:");
  for (const cc of ["USA", "DEU", "JPN", "RUS", "BRA", "TUR", "GBR", "CHN", "IND"]) {
    if (coefs[cc]) console.log(`  ${cc}  ${(coefs[cc].country||"").padEnd(22)} coef=${coefs[cc].coefficient}  (\$${coefs[cc].dollar_price})`);
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch(e => { console.error(`fetch_bigmac failed: ${e.message}`); process.exit(1); });
}
