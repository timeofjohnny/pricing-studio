#!/usr/bin/env node
// Fetch Apple's price tier catalog (customerPrice per currency) via the App Store
// Connect REST API. Caches to .pricing_cache_tiers.json.
//
// Apple exposes per-territory price points on any subscription/IAP — the tier values
// (per currency) are universal across products in the same group. We use ALL apps'
// subscriptions/IAPs and harvest tiers per currency, deduplicating across products.
//
// Run: node scripts/fetch_apple_tiers.mjs [--force]

import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { ascGetAll } from "./asc_api.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
const CACHE = path.join(ROOT, ".pricing_cache_tiers.json");

async function pickAnySubscriptionOrIap() {
  // Find any subscription or IAP across the account; we only need ONE to enumerate tiers,
  // since price points are universal per currency within Apple's catalog.
  const apps = await ascGetAll("/v1/apps", { limit: 200 });
  for (const app of apps.data) {
    try {
      const groups = await ascGetAll(`/v1/apps/${app.id}/subscriptionGroups`, { limit: 1 });
      for (const g of groups.data) {
        const subs = await ascGetAll(`/v1/subscriptionGroups/${g.id}/subscriptions`, { limit: 1 });
        if (subs.data[0]) return { kind: "subscription", id: subs.data[0].id };
      }
    } catch {}
    try {
      const iaps = await ascGetAll(`/v1/apps/${app.id}/inAppPurchasesV2`, { limit: 1 });
      if (iaps.data[0]) return { kind: "iap", id: iaps.data[0].id };
    } catch {}
  }
  throw new Error("No subscriptions or IAPs found in any app — cannot derive tiers");
}

async function fetchTiersForTerritory(source, territory) {
  // ASC paginates a territory's price points by ascending price; we sweep all pages.
  const url = source.kind === "subscription"
    ? `/v1/subscriptions/${source.id}/pricePoints`
    : `/v1/inAppPurchases/${source.id}/pricePoints`;
  const r = await ascGetAll(url, { "filter[territory]": territory, "include": "territory", limit: 200 });
  let currency = null;
  for (const inc of r.included) {
    if (inc.type === "territories" && inc.id === territory) {
      currency = inc.attributes?.currency;
      break;
    }
  }
  const prices = [];
  for (const pp of r.data) {
    const amount = parseFloat(pp.attributes?.customerPrice);
    if (Number.isFinite(amount)) prices.push(amount);
  }
  return { currency, prices: [...new Set(prices)].sort((a, b) => a - b) };
}

async function listAllTerritories() {
  // /v1/territories — full catalog of 175+ territories with currency codes.
  const r = await ascGetAll("/v1/territories", { limit: 200 });
  return r.data.map(d => ({ iso3: d.id, currency: d.attributes?.currency }));
}

async function main() {
  const force = process.argv.includes("--force");
  if (!force) {
    try { await fs.access(CACHE); console.log(`Cache exists: ${path.relative(ROOT, CACHE)} — pass --force to refresh`); return; }
    catch {}
  }

  const source = await pickAnySubscriptionOrIap();
  console.log(`Using ${source.kind} ${source.id} to enumerate tiers`);

  const territories = await listAllTerritories();
  console.log(`Apple territories: ${territories.length}`);

  // Group territories by currency; sample one per currency (tier values are universal per currency).
  const seenCurrencies = new Map();
  for (const t of territories) {
    if (t.currency && !seenCurrencies.has(t.currency)) seenCurrencies.set(t.currency, t.iso3);
  }
  console.log(`Unique currencies: ${seenCurrencies.size}`);

  const out = {};
  let i = 0;
  // Parallel batches of 5 to avoid hammering Apple.
  const entries = [...seenCurrencies.entries()];
  const batchSize = 5;
  for (let off = 0; off < entries.length; off += batchSize) {
    const batch = entries.slice(off, off + batchSize);
    await Promise.all(batch.map(async ([currency, iso3]) => {
      try {
        const { prices } = await fetchTiersForTerritory(source, iso3);
        out[currency] = prices;
        console.log(`  ${currency} (${iso3}): ${prices.length} tiers`);
      } catch (e) {
        console.warn(`  ${currency} (${iso3}): FAILED — ${e.message}`);
      }
    }));
    i += batch.length;
  }

  await fs.writeFile(CACHE, JSON.stringify(out, null, 2) + "\n", "utf8");
  console.log(`\n✓ Saved ${path.relative(ROOT, CACHE)} — ${Object.keys(out).length} currencies`);
}

main().catch(e => { console.error(`fetch_apple_tiers failed: ${e.message}`); process.exit(1); });
