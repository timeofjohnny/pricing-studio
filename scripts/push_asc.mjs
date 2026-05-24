#!/usr/bin/env node
// Push IAP configuration from apps/<bundle>/pricing.json to App Store Connect.
//
// Idempotent: skips creation if a resource with the same canonical key exists, but always
// re-applies metadata. Resolves the active app from .current-app, or --app <bundle> flag.

import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import crypto from "node:crypto";
import { ascGet, ascGetAll, ascPost, ascPatch, ascDelete, decodeAscId } from "./asc_api.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");

const cFg = (s) => `\x1b[1;36m${s}\x1b[0m`;
const cOk = (s) => `\x1b[1;32m${s}\x1b[0m`;
const cWa = (s) => `\x1b[1;33m${s}\x1b[0m`;
const log = (...a) => console.log(cFg("▸"), ...a);
const ok  = (...a) => console.log(" ", cOk("✓"), ...a);
const warn = (...a) => console.log(" ", cWa("!"), ...a);

async function resolveActiveBundle() {
  let bundle = "";
  for (let i = 2; i < process.argv.length; i++) {
    if (process.argv[i] === "--app" && process.argv[i + 1]) { bundle = process.argv[i + 1]; break; }
  }
  if (!bundle) {
    try { bundle = (await fs.readFile(path.join(ROOT, ".current-app"), "utf8")).trim(); } catch {}
  }
  if (!bundle) throw new Error(".current-app missing and no --app <bundle> passed");
  return bundle;
}

// ---------- Lookups (return { id, name } or null) ----------
// Returning the current Apple-side name (reference name) lets the caller diff
// against the local desired name and PATCH if they differ. Without this,
// `ensure*` would just skip-if-exists and never propagate reference-name edits.
async function findGroupId(appId, referenceName) {
  const r = await ascGetAll(`/v1/apps/${appId}/subscriptionGroups`, { limit: 200 });
  const m = r.data.find(d => d.attributes?.referenceName === referenceName);
  return m ? { id: m.id, name: m.attributes?.referenceName || "" } : null;
}
// Direct lookup by Apple-managed group ID. Used when pricing.json has
// `apple_id` (set by pull), so renames don't break the next push.
async function findGroupById(groupId) {
  try {
    const r = await ascGet(`/v1/subscriptionGroups/${groupId}`);
    if (!r?.data) return null;
    return { id: r.data.id, name: r.data.attributes?.referenceName || "" };
  } catch { return null; }
}
async function findSubId(groupId, productId) {
  const r = await ascGetAll(`/v1/subscriptionGroups/${groupId}/subscriptions`, { limit: 200 });
  const m = r.data.find(d => d.attributes?.productId === productId);
  return m ? { id: m.id, name: m.attributes?.name || "" } : null;
}
async function findIapId(appId, productId) {
  const r = await ascGetAll(`/v1/apps/${appId}/inAppPurchasesV2`, { limit: 200 });
  const m = r.data.find(d => d.attributes?.productId === productId);
  return m ? { id: m.id, name: m.attributes?.name || "" } : null;
}
// Returns Map<locale, { id, name, description }>. One paginated GET per call;
// upsert helpers below use this instead of N×find-by-locale (avoids O(n²) GETs).
async function listSubLocalizations(subId) {
  const r = await ascGetAll(`/v1/subscriptions/${subId}/subscriptionLocalizations`, { limit: 200 });
  const out = new Map();
  for (const d of r.data) {
    const a = d.attributes || {};
    if (a.locale) out.set(a.locale, { id: d.id, name: a.name || "", description: a.description || "" });
  }
  return out;
}
async function listIapLocalizations(iapId) {
  const r = await ascGetAll(`/v2/inAppPurchases/${iapId}/inAppPurchaseLocalizations`, { limit: 200 });
  const out = new Map();
  for (const d of r.data) {
    const a = d.attributes || {};
    if (a.locale) out.set(a.locale, { id: d.id, name: a.name || "", description: a.description || "" });
  }
  return out;
}
async function listGroupLocalizations(groupId) {
  const r = await ascGetAll(`/v1/subscriptionGroups/${groupId}/subscriptionGroupLocalizations`, { limit: 200 });
  const out = new Map();
  for (const d of r.data) {
    const a = d.attributes || {};
    if (a.locale) out.set(a.locale, { id: d.id, name: a.name || "" });
  }
  return out;
}

// ---------- App-info Privacy URL ----------
async function setAppInfoPrivacyUrl(appId, locale, url) {
  // Get the appInfo, find the localization for `locale`, PATCH privacyPolicyUrl.
  const infos = await ascGet(`/v1/apps/${appId}/appInfos`, { limit: 1 });
  const appInfoId = infos.data?.[0]?.id;
  if (!appInfoId) { warn("no appInfo found — skipping"); return; }
  const locs = await ascGetAll(`/v1/appInfos/${appInfoId}/appInfoLocalizations`, { limit: 200 });
  const existing = locs.data.find(d => d.attributes?.locale === locale);
  if (existing) {
    await ascPatch(`/v1/appInfoLocalizations/${existing.id}`, {
      data: { type: "appInfoLocalizations", id: existing.id, attributes: { privacyPolicyUrl: url } }
    });
  } else {
    await ascPost("/v1/appInfoLocalizations", {
      data: {
        type: "appInfoLocalizations",
        attributes: { locale, privacyPolicyUrl: url },
        relationships: { appInfo: { data: { type: "appInfos", id: appInfoId } } },
      }
    });
  }
}

// ---------- Subscription groups ----------
async function ensureGroup(appId, refName, appleId) {
  // Prefer lookup by Apple-managed group ID (rename-stable), fall back to
  // refName (used on first push when local doc has no apple_id yet).
  let existing = appleId ? await findGroupById(appleId) : null;
  if (!existing) existing = await findGroupId(appId, refName);
  if (existing) {
    ok(`Group exists: ${existing.id}`);
    if (refName && existing.name !== refName) {
      await ascPatch(`/v1/subscriptionGroups/${existing.id}`, {
        data: {
          type: "subscriptionGroups",
          id: existing.id,
          attributes: { referenceName: refName },
        },
      });
      ok(`  Renamed group: "${existing.name}" → "${refName}"`);
    }
    return existing.id;
  }
  const r = await ascPost("/v1/subscriptionGroups", {
    data: {
      type: "subscriptionGroups",
      attributes: { referenceName: refName },
      relationships: { app: { data: { type: "apps", id: appId } } },
    }
  });
  ok(`Created group ${r.data.id}`);
  return r.data.id;
}

// Diff-driven sync: create missing locales, PATCH locales with stale names,
// skip locales whose stored value already matches. Logs aggregate counts.
async function upsertGroupLocalizations(groupId, locs) {
  const existing = await listGroupLocalizations(groupId);
  let created = 0, updated = 0, unchanged = 0;
  for (const [locale, payload] of Object.entries(locs || {})) {
    const desiredName = payload.name || "";
    const have = existing.get(locale);
    if (!have) {
      await ascPost("/v1/subscriptionGroupLocalizations", {
        data: {
          type: "subscriptionGroupLocalizations",
          attributes: { locale, name: desiredName },
          relationships: { subscriptionGroup: { data: { type: "subscriptionGroups", id: groupId } } },
        },
      });
      created++;
      continue;
    }
    if (have.name === desiredName) { unchanged++; continue; }
    await ascPatch(`/v1/subscriptionGroupLocalizations/${have.id}`, {
      data: {
        type: "subscriptionGroupLocalizations",
        id: have.id,
        attributes: { name: desiredName },
      },
    });
    updated++;
  }
  if (created || updated || unchanged) ok(`Group localizations: ${created} created, ${updated} updated, ${unchanged} unchanged`);
}

// ---------- Subscriptions ----------
async function ensureSubscription(groupId, productId, refName, period) {
  const existing = await findSubId(groupId, productId);
  if (existing) {
    ok(`Sub exists: ${existing.id}`);
    // PATCH the reference name (`attributes.name`) if it diverges from the
    // local desired refName. productId stays stable across renames (Apple
    // forbids changing it), so the lookup is by productId and the rename
    // surfaces here as a name mismatch.
    if (refName && existing.name !== refName) {
      await ascPatch(`/v1/subscriptions/${existing.id}`, {
        data: {
          type: "subscriptions",
          id: existing.id,
          attributes: { name: refName },
        },
      });
      ok(`  Renamed sub: "${existing.name}" → "${refName}"`);
    }
    return existing.id;
  }
  const r = await ascPost("/v1/subscriptions", {
    data: {
      type: "subscriptions",
      attributes: { name: refName, productId, subscriptionPeriod: period },
      relationships: { group: { data: { type: "subscriptionGroups", id: groupId } } },
    }
  });
  ok(`Created sub ${r.data.id}`);
  return r.data.id;
}

async function upsertSubLocalizations(subId, locs) {
  const existing = await listSubLocalizations(subId);
  let created = 0, updated = 0, unchanged = 0;
  for (const [locale, payload] of Object.entries(locs || {})) {
    const desiredName = payload.display_name || "";
    const desiredDesc = payload.description || "";
    const have = existing.get(locale);
    if (!have) {
      await ascPost("/v1/subscriptionLocalizations", {
        data: {
          type: "subscriptionLocalizations",
          attributes: { locale, name: desiredName, description: desiredDesc },
          relationships: { subscription: { data: { type: "subscriptions", id: subId } } },
        },
      });
      created++;
      continue;
    }
    if (have.name === desiredName && have.description === desiredDesc) { unchanged++; continue; }
    await ascPatch(`/v1/subscriptionLocalizations/${have.id}`, {
      data: {
        type: "subscriptionLocalizations",
        id: have.id,
        attributes: { name: desiredName, description: desiredDesc },
      },
    });
    updated++;
  }
  if (created || updated || unchanged) ok(`  Localizations: ${created} created, ${updated} updated, ${unchanged} unchanged`);
}

async function setSubAvailability(subId, territories, availableInNewTerritories = true) {
  // Diff-first: skip the POST if Apple already has exactly this number of territories.
  // The compound response inlines only 10 territories regardless of `limit`, but the
  // `meta.paging.total` is authoritative. Since both sides start from Apple's full
  // catalog the count is sufficient (any subset would have a smaller `total`).
  try {
    const r = await ascGet(`/v1/subscriptions/${subId}/subscriptionAvailability`,
      { "include": "availableTerritories" });
    const total = r.data?.relationships?.availableTerritories?.meta?.paging?.total;
    if (total === territories.length) return false;
  } catch { /* no availability yet — fall through to POST */ }
  const territoryRefs = territories.map(t => ({ type: "territories", id: t }));
  await ascPost("/v1/subscriptionAvailabilities", {
    data: {
      type: "subscriptionAvailabilities",
      attributes: { availableInNewTerritories },
      relationships: {
        subscription: { data: { type: "subscriptions", id: subId } },
        availableTerritories: { data: territoryRefs },
      },
    }
  });
  return true;
}

// Concurrency limiter for parallel POSTs — Apple's API tolerates ~5 in flight
// without 429ing on this endpoint; the asc_api retry layer handles any backoff.
async function parallelMap(items, workerCount, fn) {
  const results = new Array(items.length);
  let next = 0;
  async function worker() {
    while (next < items.length) {
      const i = next++;
      try { results[i] = { ok: true, value: await fn(items[i], i) }; }
      catch (e) { results[i] = { ok: false, error: e }; }
    }
  }
  await Promise.all(Array.from({ length: workerCount }, () => worker()));
  return results;
}

// Parallel resolve with a sequential retry pass for failures. Under high parallel
// load, ASC sometimes lets requests hang past the per-attempt 30s timeout; after
// 4 retries those tasks give up and `parallelMap` returns {ok:false}. We collect
// the failures and retry them serially — slow path, but ensures no territory is
// silently dropped from the push.
//
// `getTag(item)` produces a short human label (usually a territory code) used in
// warn() messages so the user sees exactly which item failed and why.
async function resolveWithRetry(items, workerCount, fn, label, getTag) {
  const tagOf = getTag || ((item) => Array.isArray(item) ? item[0] : (item?.territory ?? String(item)));
  const out = [];
  const parallel = await parallelMap(items, workerCount, fn);
  const failures = [];
  const errorMessages = new Map(); // item-index → error message (preserves why-it-failed for retry log)
  for (let i = 0; i < parallel.length; i++) {
    const r = parallel[i];
    if (r.ok && r.value) out.push(r.value);
    else {
      failures.push(items[i]);
      if (!r.ok && r.error) errorMessages.set(items[i], r.error.message);
    }
  }
  if (failures.length) {
    warn(`  ${failures.length} of ${items.length} ${label} dropped by parallel pass, retrying sequentially…`);
    for (const item of failures) {
      const tag = tagOf(item);
      const firstErr = errorMessages.get(item);
      try {
        const v = await fn(item);
        if (v) {
          out.push(v);
          ok(`  recovered ${tag} on retry`);
        } else {
          warn(`  ! ${tag}: no matching price-point on retry${firstErr ? ` (first error: ${firstErr})` : ""}`);
        }
      } catch (e) {
        warn(`  ! ${tag}: ${e.message}${firstErr && firstErr !== e.message ? ` (first error: ${firstErr})` : ""}`);
      }
    }
  }
  return out;
}

// Set per-territory subscription prices. Diff-first: read what Apple has, POST only
// what actually changes. Override prices come from `localPrices`; everything else uses
// Apple's equalization map from the USA base price.
//
// Optimization: per-territory price-point resolution (4 paginated GETs per country)
// is the expensive step, so we resolve overrides ONLY for territories whose target
// differs from what Apple currently has. For an idempotent re-run this is zero.
async function setSubPrices(subId, basePriceUsd, localPrices = {}) {
  // Equalize map (USA pricePoint → per-territory default IDs) is only needed
  // as a FALLBACK for territories that have no entry in `localPrices`. When
  // regen_pricing.mjs has filled local_prices for every Apple territory
  // (the normal case), the fallback is never used and we can skip the two
  // USA pricePoint / equalizations GETs entirely.
  const localCount = Object.keys(localPrices || {}).filter(t => {
    const v = localPrices[t];
    return v && Number.isFinite(v.amount) && v.amount > 0;
  }).length;
  // Apple's catalog is currently 175 territories; treat anything ≥ 170 as full
  // coverage to allow for occasional ASC churn.
  const fullCoverage = localCount >= 170;

  let defaultByTerritory = new Map();
  if (!fullCoverage) {
    // 1) USA base price-point.
    const usaPP = await ascGetAll(`/v1/subscriptions/${subId}/pricePoints`,
      { "filter[territory]": "USA", limit: 200 });
    let usaBase = null, bestDelta = Infinity;
    for (const pp of usaPP.data) {
      const cp = parseFloat(pp.attributes?.customerPrice);
      if (!Number.isFinite(cp)) continue;
      const d = Math.abs(cp - basePriceUsd);
      if (d < bestDelta) { bestDelta = d; usaBase = pp; }
    }
    if (!usaBase) throw new Error(`no USA price point near $${basePriceUsd}`);

    // 2) Equalization map — Apple's default per-territory mapping from this USA base.
    const eq = await ascGetAll(`/v1/subscriptionPricePoints/${usaBase.id}/equalizations`, { limit: 200 });
    for (const e of eq.data) {
      const t = e.relationships?.territory?.data?.id;
      if (t) defaultByTerritory.set(t, e.id);
    }
  }

  // 3) Read current state.
  const cur = await ascGetAll(`/v1/subscriptions/${subId}/prices`,
    { include: "subscriptionPricePoint,territory", limit: 200 });
  const currentByTerritory = new Map(); // iso3 → { ppId, amount }
  const currentAmountByPP = new Map();
  for (const inc of cur.included) {
    if (inc.type !== "subscriptionPricePoints") continue;
    const amt = parseFloat(inc.attributes?.customerPrice);
    if (Number.isFinite(amt)) currentAmountByPP.set(inc.id, amt);
  }
  for (const entry of cur.data) {
    const decoded = decodeAscId(entry.id) || {};
    if (String(decoded.p ?? "") !== "0") continue;
    const t = entry.relationships?.territory?.data?.id;
    const ppId = entry.relationships?.subscriptionPricePoint?.data?.id;
    if (t && ppId) currentByTerritory.set(t, { ppId, amount: currentAmountByPP.get(ppId) });
  }

  // 4) Diff: for each territory, decide target price-point. Resolve override ID lazily
  // and only for territories whose current price doesn't already match the override
  // amount. This avoids resolving 175 overrides when re-pulled local_prices already
  // match what Apple has.
  const allTerritories = new Set([...defaultByTerritory.keys(), ...Object.keys(localPrices || {})]);
  const needsOverrideResolution = []; // [iso3, targetAmount]
  const directTargets = new Map(); // iso3 → ppId (overrides we already know aren't needed; default fallbacks)

  for (const territory of allTerritories) {
    const ov = localPrices?.[territory];
    const overrideAmt = ov && Number.isFinite(ov.amount) && ov.amount > 0 ? ov.amount : null;
    const curEntry = currentByTerritory.get(territory);

    if (overrideAmt != null) {
      // If current matches override (within charm tolerance), no work needed.
      if (curEntry && Math.abs(curEntry.amount - overrideAmt) < 0.005) continue;
      needsOverrideResolution.push([territory, overrideAmt]);
    } else {
      // No override → target is the equalization default.
      const defaultPP = defaultByTerritory.get(territory);
      if (!defaultPP) continue;
      if (curEntry?.ppId === defaultPP) continue;
      directTargets.set(territory, defaultPP);
    }
  }

  // 5) Resolve override price-point IDs ONLY for territories that actually need
  // a change. Apple returns ~801 price tiers per territory, so a comma-separated
  // batch query would balloon to ~140K rows — actually slower than per-territory.
  // Concurrency 6 + sequential retry-pass keeps total wall-clock low while
  // catching transient parallel-load failures that would otherwise silently drop.
  const overrideTargets = new Map();
  if (needsOverrideResolution.length) {
    const resolved = await resolveWithRetry(needsOverrideResolution, 6,
      async ([territory, amount]) => {
        const pps = await ascGetAll(`/v1/subscriptions/${subId}/pricePoints`,
          { "filter[territory]": territory, limit: 200 });
        let best = null, delta = Infinity;
        for (const pp of pps.data) {
          const cp = parseFloat(pp.attributes?.customerPrice);
          if (!Number.isFinite(cp)) continue;
          const d = Math.abs(cp - amount);
          if (d < delta) { delta = d; best = pp; }
        }
        return best ? { territory, pricePointId: best.id } : null;
      },
      "sub price overrides",
    );
    for (const r of resolved) overrideTargets.set(r.territory, r.pricePointId);
  }

  // 6) Build POST list — overrides + direct defaults.
  const tasks = [];
  for (const [territory, ppId] of overrideTargets) tasks.push({ territory, pricePointId: ppId });
  for (const [territory, ppId] of directTargets) tasks.push({ territory, pricePointId: ppId });
  if (!tasks.length) return 0;

  // 7) Parallel POSTs with sequential retry-pass for failures. Concurrency 6
  // stays under Apple's per-minute soft ceiling; per-territory failures (after
  // both passes) are logged with the actual error so nothing fails silently.
  const succeeded = await resolveWithRetry(tasks, 6,
    async (task) => {
      await ascPost("/v1/subscriptionPrices", {
        data: {
          type: "subscriptionPrices",
          attributes: { startDate: null },
          relationships: {
            subscription: { data: { type: "subscriptions", id: subId } },
            subscriptionPricePoint: { data: { type: "subscriptionPricePoints", id: task.pricePointId } },
            territory: { data: { type: "territories", id: task.territory } },
          },
        },
      });
      return task.territory;
    },
    "sub price POSTs",
    (task) => task.territory,
  );
  return succeeded.length;
}

// Sync subscription introductory offers against Apple. Apple stores one record
// per (sub, territory); there's no batch POST (we verified: the `included` array
// trick yields 409). So this is per-territory, parallelised + retried like prices.
//
// `defaultOffer`  = applied to every territory unless overridden (or null = no default).
// `overrides[t]`  = per-territory override:
//                    { mode, duration, periods } → use this tuple for territory t
//                    null                        → no offer in territory t (delete if exists)
// `allTerritories` = territories where the sub is available (target set).
//
// Diff-and-act:
//   territory's desired tuple == existing tuple → skip
//   territory has existing but desired null     → DELETE
//   territory has existing different tuple      → DELETE + POST (Apple lacks PATCH for mode/duration/periods)
//   territory has no existing but desired tuple → POST
// Returns counts {created, deleted, skipped, unchanged}.
export async function syncSubIntroOffers(subId, defaultOffer, overrides, allTerritories) {
  // 1) Read what Apple currently has. Include subscriptionPricePoint so the
  // diff can compare price-point IDs for PAYG/PUF offers — without that, every
  // re-run would re-DELETE+POST identical paid intros.
  const existingResp = await ascGetAll(`/v1/subscriptions/${subId}/introductoryOffers`,
    { include: "territory,subscriptionPricePoint", limit: 200 });
  const existingByT = new Map(); // iso3 → { id, tuple, endDate, pricePointId }
  for (const d of existingResp.data || []) {
    const t = d.relationships?.territory?.data?.id;
    if (!t) continue;
    const a = d.attributes || {};
    const tuple = { mode: a.offerMode, duration: a.duration, periods: a.numberOfPeriods || 1 };
    const ppId = d.relationships?.subscriptionPricePoint?.data?.id || null;
    existingByT.set(t, { id: d.id, tuple, endDate: a.endDate || null, pricePointId: ppId });
  }

  // 2) Build desired tuple per territory.
  const desiredByT = new Map(); // iso3 → tuple | null
  for (const t of allTerritories) {
    if (overrides && t in overrides) {
      desiredByT.set(t, overrides[t]);
    } else if (defaultOffer) {
      desiredByT.set(t, defaultOffer);
    } else {
      desiredByT.set(t, null);
    }
  }

  // 2b) For every distinct USD intro price across desired PAYG/PUF tuples,
  // resolve USA's subscriptionPricePoint + its equalizations once — gives us a
  // territory → price-point-ID map at the same USD amount. Most apps use one
  // universal intro price, so this collapses to two API calls regardless of
  // territory count.
  const desiredPriceUsds = new Set();
  for (const t of allTerritories) {
    const want = desiredByT.get(t);
    if (want && want.mode !== "FREE_TRIAL" && Number.isFinite(want.price_usd) && want.price_usd > 0) {
      desiredPriceUsds.add(want.price_usd);
    }
  }
  const ppMapByUsd = new Map(); // usd → Map<iso3, pricePointId>
  for (const usd of desiredPriceUsds) {
    const usaPP = await ascGetAll(`/v1/subscriptions/${subId}/pricePoints`,
      { "filter[territory]": "USA", limit: 200 });
    let usaBest = null, delta = Infinity;
    for (const pp of usaPP.data) {
      const cp = parseFloat(pp.attributes?.customerPrice);
      if (!Number.isFinite(cp)) continue;
      const d = Math.abs(cp - usd);
      if (d < delta) { delta = d; usaBest = pp; }
    }
    if (!usaBest) throw new Error(`no USA price-point near $${usd} for intro offer`);
    const eq = await ascGetAll(`/v1/subscriptionPricePoints/${usaBest.id}/equalizations`,
      { include: "territory", limit: 200 });
    const tMap = new Map([["USA", usaBest.id]]);
    for (const e of eq.data) {
      const t = e.relationships?.territory?.data?.id;
      if (t) tMap.set(t, e.id);
    }
    ppMapByUsd.set(usd, tMap);
  }
  const resolvePricePoint = (territory, tuple) => {
    if (!tuple || tuple.mode === "FREE_TRIAL") return null;
    if (!Number.isFinite(tuple.price_usd) || tuple.price_usd <= 0) return null;
    return ppMapByUsd.get(tuple.price_usd)?.get(territory) || null;
  };

  // 3) Diff into delete + create lists. For PAYG/PUF, equality also requires
  // the resolved price-point ID to match the existing one.
  const toDelete = [];
  const toCreate = [];
  let unchanged = 0;
  const tupleEq = (a, b) =>
    a && b && a.mode === b.mode && a.duration === b.duration && (a.periods || 1) === (b.periods || 1);
  for (const t of allTerritories) {
    const want = desiredByT.get(t);
    const have = existingByT.get(t);
    if (!want && !have) continue;
    if (!want && have) { toDelete.push({ id: have.id, territory: t }); continue; }
    const wantPP = resolvePricePoint(t, want);
    if (want && !have) { toCreate.push({ territory: t, tuple: want, pricePointId: wantPP }); continue; }
    const samePP = (want.mode === "FREE_TRIAL") || (wantPP && wantPP === have.pricePointId);
    if (tupleEq(have.tuple, want) && samePP && !have.endDate) { unchanged++; continue; }
    toDelete.push({ id: have.id, territory: t });
    toCreate.push({ territory: t, tuple: want, pricePointId: wantPP });
  }

  // 4) Execute deletes — bulk endpoint with `subscriptionIntroductoryOffers`
  // resource type in the linkage body. (Apple's docs use `introductoryOffers`
  // but the running API rejects that with 409 INVALID_RELATIONSHIP — the
  // canonical type is the full one.)
  if (toDelete.length) {
    if (toDelete.length > 5) {
      await ascDelete(`/v1/subscriptions/${subId}/relationships/introductoryOffers`, {
        data: toDelete.map(d => ({ type: "subscriptionIntroductoryOffers", id: d.id })),
      });
    } else {
      await resolveWithRetry(toDelete, 6,
        async ({ id, territory }) => {
          await ascDelete(`/v1/subscriptionIntroductoryOffers/${id}`);
          return territory;
        },
        "intro offer deletes",
        ({ territory }) => territory,
      );
    }
  }

  // 5) Execute creates — one POST per territory, parallel + retry. PAYG/PUF
  // offers require a `subscriptionPricePoint` relationship (the intro price);
  // FREE_TRIAL offers don't take one.
  let created = 0;
  if (toCreate.length) {
    const succeeded = await resolveWithRetry(toCreate, 6,
      async ({ territory, tuple, pricePointId }) => {
        const relationships = {
          subscription: { data: { type: "subscriptions", id: subId } },
          territory:    { data: { type: "territories",   id: territory } },
        };
        if (tuple.mode !== "FREE_TRIAL") {
          if (!pricePointId) {
            throw new Error(`${tuple.mode} requires price_usd to be set on intro_offer`);
          }
          relationships.subscriptionPricePoint = {
            data: { type: "subscriptionPricePoints", id: pricePointId },
          };
        }
        await ascPost("/v1/subscriptionIntroductoryOffers", {
          data: {
            type: "subscriptionIntroductoryOffers",
            attributes: {
              offerMode: tuple.mode,
              duration: tuple.duration,
              numberOfPeriods: tuple.periods || 1,
            },
            relationships,
          },
        });
        return territory;
      },
      "intro offer creates",
      ({ territory }) => territory,
    );
    created = succeeded.length;
  }

  return { created, deleted: toDelete.length, unchanged };
}
ка
// Sync promotional offers for a single subscription. Unlike intro offers,
// promo offers are keyed by `offerCode` (immutable, part of Apple ID) and a
// single offer can apply to many territories at once (compound POST).
//
// Apple rejects PATCH of attributes (name/duration/mode/numberOfPeriods/
// offerCode) with 409, so any change to those triggers a DELETE+CREATE pair —
// price changes alone use PATCH with replacement `prices` relationship.
//
// `desiredOffers` shape (from pricing.json under product.promotional_offers):
//   [{ offer_code, name, offer_mode, duration, number_of_periods,
//      base_price_usd, local_prices: { ISO3: amount } }, ...]
//
// Skip-mode contract: if caller passes `undefined`/`null`, this function
// returns immediately — promo offers are NOT touched on Apple side.  Pass an
// empty array `[]` to explicitly wipe all promo offers.
//
// Returns counts { created, deleted, repriced, recreated, unchanged }.
export async function syncSubPromotionalOffers(subId, desiredOffers) {
  if (desiredOffers == null) return { skipped: true };

  // 1) Read what Apple has today.
  const existingResp = await ascGetAll(`/v1/subscriptions/${subId}/promotionalOffers`,
    { limit: 200 });
  const existingByCode = new Map();
  for (const d of existingResp.data || []) {
    const a = d.attributes || {};
    if (!a.offerCode) continue;
    existingByCode.set(a.offerCode, {
      id: d.id,
      name: a.name || "",
      duration: a.duration,
      numberOfPeriods: a.numberOfPeriods || 1,
      offerMode: a.offerMode,
    });
  }
  const desiredByCode = new Map();
  for (const o of desiredOffers) {
    if (!o.offer_code) continue;
    desiredByCode.set(o.offer_code, o);
  }

  // 2) Resolve per-territory price-points.
  //   - If `local_prices` is present and non-empty: per-territory lookup by
  //     local currency amount (mirrors regular setSubPrices' override logic).
  //   - If `local_prices` is empty/absent but `base_price_usd > 0`: fall back
  //     to USA price-point + auto-equalize across all 175 territories. This
  //     mirrors the "no overrides" path in setSubPrices and lets the user
  //     create a promo offer that's just "$X USD everywhere".
  const buildPricesIncluded = async (offer) => {
    const localEntries = Object.entries(offer.local_prices || {})
      .map(([t, v]) => {
        const amt = (typeof v === "number") ? v : v?.amount;
        return Number.isFinite(amt) && amt > 0 ? [t, amt] : null;
      })
      .filter(Boolean);

    let resolved = [];
    if (localEntries.length) {
      resolved = await resolveWithRetry(localEntries, 6,
        async ([terr, amount]) => {
          const pps = await ascGetAll(`/v1/subscriptions/${subId}/pricePoints`,
            { "filter[territory]": terr, limit: 200 });
          let best = null, delta = Infinity;
          for (const pp of pps.data) {
            const cp = parseFloat(pp.attributes?.customerPrice);
            if (!Number.isFinite(cp)) continue;
            const d = Math.abs(cp - amount);
            if (d < delta) { delta = d; best = pp; }
          }
          if (!best) return null;
          return { territory: terr, pricePointId: best.id };
        },
        `promo offer "${offer.offer_code}" price points`,
        ([terr]) => terr,
      );
    } else if (Number.isFinite(offer.base_price_usd) && offer.base_price_usd > 0) {
      // Auto-equalize fallback. Pick USA pricePoint closest to base_price_usd,
      // then read its equalization map — gives us iso3 → priceID for every
      // supported territory in two API calls.
      const usaPP = await ascGetAll(`/v1/subscriptions/${subId}/pricePoints`,
        { "filter[territory]": "USA", limit: 200 });
      let usaBest = null, delta = Infinity;
      for (const pp of usaPP.data) {
        const cp = parseFloat(pp.attributes?.customerPrice);
        if (!Number.isFinite(cp)) continue;
        const d = Math.abs(cp - offer.base_price_usd);
        if (d < delta) { delta = d; usaBest = pp; }
      }
      if (usaBest) {
        const eq = await ascGetAll(`/v1/subscriptionPricePoints/${usaBest.id}/equalizations`,
          { include: "territory", limit: 200 });
        resolved.push({ territory: "USA", pricePointId: usaBest.id });
        for (const e of eq.data) {
          const t = e.relationships?.territory?.data?.id;
          if (t) resolved.push({ territory: t, pricePointId: e.id });
        }
      }
    }

    const included = [];
    const refs = [];
    let i = 0;
    for (const r of resolved) {
      if (!r) continue;
      const localId = "$" + "{p" + (i++) + "}";
      refs.push({ type: "subscriptionPromotionalOfferPrices", id: localId });
      included.push({
        type: "subscriptionPromotionalOfferPrices",
        id: localId,
        relationships: {
          subscriptionPricePoint: { data: { type: "subscriptionPricePoints", id: r.pricePointId } },
          territory: { data: { type: "territories", id: r.territory } },
        },
      });
    }
    return { included, refs };
  };

  // 3) Diff into ops lists.
  // Apple permanently reserves offerCode + name after DELETE (you cannot
  // re-create an offer with the same code/name later — they stay "taken" even
  // after the offer disappears from the list). So we never auto-recreate on
  // immutable changes: instead, throw a helpful error and let the user either
  // (a) revert the immutable change, or (b) rename to a new offerCode (which
  // creates a new offer; the old one stays until explicitly deleted).
  const toDelete = [];        // offers in Apple but not in desired
  const toCreate = [];        // brand new offers
  const toReplacePrices = []; // offers with same immutable attrs, only prices changed
  const immutableConflicts = []; // offers where the user changed name/mode/duration/periods
  let unchanged = 0;

  for (const [code, want] of desiredByCode) {
    const have = existingByCode.get(code);
    if (!have) { toCreate.push(want); continue; }
    const wantName = want.name || code;
    const wantPeriods = want.number_of_periods || 1;
    const reasons = [];
    if (have.name !== wantName) reasons.push(`name "${have.name}" → "${wantName}"`);
    if (have.offerMode !== want.offer_mode) reasons.push(`mode ${have.offerMode} → ${want.offer_mode}`);
    if (have.duration !== want.duration) reasons.push(`duration ${have.duration} → ${want.duration}`);
    if (have.numberOfPeriods !== wantPeriods) reasons.push(`periods ${have.numberOfPeriods} → ${wantPeriods}`);
    if (reasons.length) { immutableConflicts.push({ code, reasons }); continue; }
    const hasLocal = want.local_prices && Object.keys(want.local_prices).length;
    const hasBaseFallback = Number.isFinite(want.base_price_usd) && want.base_price_usd > 0;
    if (hasLocal || hasBaseFallback) {
      toReplacePrices.push({ id: have.id, want });
    } else {
      unchanged++;
    }
  }
  for (const [code, have] of existingByCode) {
    if (!desiredByCode.has(code)) toDelete.push({ id: have.id, code });
  }

  if (immutableConflicts.length) {
    const detail = immutableConflicts.map(c => `${c.code} (${c.reasons.join(", ")})`).join("; ");
    throw new Error(
      `${immutableConflicts.length} promo offer(s) need immutable attrs changed: ${detail}. ` +
      `Apple permanently reserves offerCode/name after DELETE, so these cannot be recreated with the same code. ` +
      `To change name/mode/duration/periods, give the offer a NEW offer_code (the old one will be deleted on push if absent locally).`
    );
  }

  // 4) Execute deletes (no recreate concerns now).
  for (const { id, code } of toDelete) {
    await ascDelete(`/v1/subscriptionPromotionalOffers/${id}`);
    log(`    Deleted promo offer: ${code}`);
  }

  // 5) Compound POST for creates.
  let created = 0;
  for (const want of toCreate) {
    const { included, refs } = await buildPricesIncluded(want);
    if (!refs.length) {
      warn(`    Promo offer "${want.offer_code}" has no resolvable prices — skipping`);
      continue;
    }
    await ascPost("/v1/subscriptionPromotionalOffers", {
      data: {
        type: "subscriptionPromotionalOffers",
        attributes: {
          name: want.name || want.offer_code,
          offerCode: want.offer_code,
          duration: want.duration,
          numberOfPeriods: want.number_of_periods || 1,
          offerMode: want.offer_mode,
        },
        relationships: {
          subscription: { data: { type: "subscriptions", id: subId } },
          prices: { data: refs },
        },
      },
      included,
    });
    created++;
  }

  // 6) PATCH prices for unchanged-immutable matches.
  let repriced = 0;
  for (const { id, want } of toReplacePrices) {
    const { included, refs } = await buildPricesIncluded(want);
    if (!refs.length) continue;
    await ascPatch(`/v1/subscriptionPromotionalOffers/${id}`, {
      data: {
        type: "subscriptionPromotionalOffers",
        id,
        relationships: { prices: { data: refs } },
      },
      included,
    });
    repriced++;
  }

  return { created, deleted: toDelete.length, repriced, unchanged };
}

// ---------- IAPs ----------
async function ensureIap(appId, productId, refName, type) {
  const existing = await findIapId(appId, productId);
  if (existing) {
    ok(`IAP exists: ${existing.id}`);
    if (refName && existing.name !== refName) {
      await ascPatch(`/v2/inAppPurchases/${existing.id}`, {
        data: {
          type: "inAppPurchases",
          id: existing.id,
          attributes: { name: refName },
        },
      });
      ok(`  Renamed IAP: "${existing.name}" → "${refName}"`);
    }
    return existing.id;
  }
  const r = await ascPost("/v2/inAppPurchases", {
    data: {
      type: "inAppPurchases",
      attributes: { name: refName, productId, inAppPurchaseType: type },
      relationships: { app: { data: { type: "apps", id: appId } } },
    }
  });
  ok(`Created IAP ${r.data.id}`);
  return r.data.id;
}

async function upsertIapLocalizations(iapId, locs) {
  const existing = await listIapLocalizations(iapId);
  let created = 0, updated = 0, unchanged = 0;
  for (const [locale, payload] of Object.entries(locs || {})) {
    const desiredName = payload.display_name || "";
    const desiredDesc = payload.description || "";
    const have = existing.get(locale);
    if (!have) {
      await ascPost("/v1/inAppPurchaseLocalizations", {
        data: {
          type: "inAppPurchaseLocalizations",
          attributes: { locale, name: desiredName, description: desiredDesc },
          relationships: { inAppPurchaseV2: { data: { type: "inAppPurchases", id: iapId } } },
        },
      });
      created++;
      continue;
    }
    if (have.name === desiredName && have.description === desiredDesc) { unchanged++; continue; }
    await ascPatch(`/v1/inAppPurchaseLocalizations/${have.id}`, {
      data: {
        type: "inAppPurchaseLocalizations",
        id: have.id,
        attributes: { name: desiredName, description: desiredDesc },
      },
    });
    updated++;
  }
  if (created || updated || unchanged) ok(`  Localizations: ${created} created, ${updated} updated, ${unchanged} unchanged`);
}

async function setIapAvailability(iapId, territories, availableInNewTerritories = true) {
  try {
    const r = await ascGet(`/v2/inAppPurchases/${iapId}/inAppPurchaseAvailability`,
      { "include": "availableTerritories" });
    const total = r.data?.relationships?.availableTerritories?.meta?.paging?.total;
    if (total === territories.length) return false;
  } catch { /* no availability yet */ }
  const territoryRefs = territories.map(t => ({ type: "territories", id: t }));
  await ascPost("/v1/inAppPurchaseAvailabilities", {
    data: {
      type: "inAppPurchaseAvailabilities",
      attributes: { availableInNewTerritories },
      relationships: {
        inAppPurchase: { data: { type: "inAppPurchases", id: iapId } },
        availableTerritories: { data: territoryRefs },
      },
    }
  });
  return true;
}

async function setIapPriceSchedule(iapId, basePriceUsd, localPrices = {}) {
  // 0) If schedule already exists with the same manual prices, skip — Apple's
  // `inAppPurchasePriceSchedules` POST creates a NEW schedule each time, which can
  // 429 on rapid re-runs. Diff-first against existing manualPrices.
  let existingManual = null;
  try {
    const r = await ascGetAll(`/v1/inAppPurchasePriceSchedules/${iapId}/manualPrices`,
      { "include": "inAppPurchasePricePoint,territory", limit: 200 });
    existingManual = new Map();
    const ppById = new Map();
    for (const inc of r.included) if (inc.type === "inAppPurchasePricePoints") ppById.set(inc.id, inc);
    for (const pr of r.data) {
      const iso3 = pr.relationships?.territory?.data?.id;
      const ppId = pr.relationships?.inAppPurchasePricePoint?.data?.id;
      const pp = ppById.get(ppId);
      if (iso3 && pp) existingManual.set(iso3, parseFloat(pp.attributes?.customerPrice));
    }
  } catch { /* no schedule yet — create one below */ }

  // 1) USA base price-point — targeted by territory filter.
  const usaPP = await ascGetAll(`/v2/inAppPurchases/${iapId}/pricePoints`,
    { "filter[territory]": "USA", limit: 200 });
  let usaBase = null, delta = Infinity;
  for (const pp of usaPP.data) {
    const cp = parseFloat(pp.attributes?.customerPrice);
    if (!Number.isFinite(cp)) continue;
    const d = Math.abs(cp - basePriceUsd);
    if (d < delta) { delta = d; usaBase = pp; }
  }
  if (!usaBase) throw new Error(`no USA price point near $${basePriceUsd}`);

  // 2) For each override territory, fetch its price-points and find the match.
  // ~801 price tiers per territory ⇒ a comma-separated batch query would balloon
  // (140K rows). Parallel resolve with sequential retry-pass for failures.
  const manualEntries = [{ territory: "USA", pricePointId: usaBase.id }];
  const overrideEntries = Object.entries(localPrices || {})
    .filter(([t, info]) => t && t !== "USA" && Number.isFinite(info?.amount) && info.amount > 0);
  const found = await resolveWithRetry(overrideEntries, 6,
    async ([territory, info]) => {
      const pps = await ascGetAll(`/v2/inAppPurchases/${iapId}/pricePoints`,
        { "filter[territory]": territory, limit: 200 });
      let best = null, d2 = Infinity;
      for (const pp of pps.data) {
        const cp = parseFloat(pp.attributes?.customerPrice);
        if (!Number.isFinite(cp)) continue;
        const dd = Math.abs(cp - info.amount);
        if (dd < d2) { d2 = dd; best = pp; }
      }
      return best ? { territory, pricePointId: best.id } : null;
    },
    "IAP price overrides",
  );
  manualEntries.push(...found);

  // Compare desired manual prices to what's already in the schedule. If every
  // territory/amount matches, skip the POST entirely — saves 429 + creation churn.
  if (existingManual) {
    const desired = new Map();
    desired.set("USA", basePriceUsd);
    for (const [iso3, info] of Object.entries(localPrices || {})) {
      if (iso3 !== "USA" && Number.isFinite(info?.amount)) desired.set(iso3, info.amount);
    }
    let allMatch = desired.size === existingManual.size;
    if (allMatch) {
      for (const [iso3, amount] of desired) {
        const have = existingManual.get(iso3);
        if (!Number.isFinite(have) || Math.abs(have - amount) > 0.005) { allMatch = false; break; }
      }
    }
    if (allMatch) return 0; // nothing to change
  }

  // Compound POST: data + included with template IDs (JSON:API atomic create).
  const included = manualEntries.map((p, idx) => ({
    type: "inAppPurchasePrices",
    id: `\${manualPrice${idx + 1}}`,
    attributes: { startDate: null },
    relationships: {
      inAppPurchasePricePoint: { data: { type: "inAppPurchasePricePoints", id: p.pricePointId } },
      territory: { data: { type: "territories", id: p.territory } },
    },
  }));
  const refs = manualEntries.map((_, idx) => ({ type: "inAppPurchasePrices", id: `\${manualPrice${idx + 1}}` }));

  await ascPost("/v1/inAppPurchasePriceSchedules", {
    data: {
      type: "inAppPurchasePriceSchedules",
      relationships: {
        inAppPurchase: { data: { type: "inAppPurchases", id: iapId } },
        baseTerritory: { data: { type: "territories", id: "USA" } },
        manualPrices: { data: refs },
      },
    },
    included,
  });
  return manualEntries.length;
}

// ---------- Multipart screenshot upload (Apple session-based) ----------
// Apple allows only ONE review screenshot per sub/IAP. POST'ing a new one when
// one already exists returns 409. We diff by sourceFileChecksum first: if it
// matches local file md5, skip the upload entirely (idempotent); otherwise
// DELETE the existing screenshot then POST the new one.

async function uploadReviewScreenshot({ data, fileName, getExistingUrl, deletePath, createPath, createBody }) {
  const localChecksum = crypto.createHash("md5").update(data).digest("hex");
  let existingId = null;
  try {
    const cur = await ascGet(getExistingUrl);
    const ex = cur?.data;
    if (ex?.id) {
      existingId = ex.id;
      if (ex.attributes?.sourceFileChecksum === localChecksum && ex.attributes?.assetDeliveryState?.state !== "PROCESSING_FAILED") {
        return { id: existingId, action: "unchanged" };
      }
    }
  } catch { /* no existing screenshot — fall through to create */ }
  if (existingId) {
    await ascDelete(`${deletePath}/${existingId}`);
  }
  const created = await ascPost(createPath, createBody);
  const id = created.data.id;
  const ops = created.data.attributes?.uploadOperations || [];
  for (const op of ops) {
    const headers = {};
    for (const h of op.requestHeaders || []) headers[h.name] = h.value;
    const slice = data.subarray(op.offset, op.offset + op.length);
    const res = await fetch(op.url, { method: op.method, headers, body: slice });
    if (!res.ok) throw new Error(`screenshot chunk upload failed: ${res.status}`);
  }
  await ascPatch(`${deletePath}/${id}`, {
    data: { type: createBody.data.type, id, attributes: { uploaded: true, sourceFileChecksum: localChecksum } },
  });
  return { id, action: existingId ? "replaced" : "created" };
}

async function uploadReviewScreenshotForSub(subId, filePath) {
  const data = await fs.readFile(filePath);
  const fileName = path.basename(filePath);
  return uploadReviewScreenshot({
    data, fileName,
    getExistingUrl: `/v1/subscriptions/${subId}/appStoreReviewScreenshot`,
    deletePath: "/v1/subscriptionAppStoreReviewScreenshots",
    createPath: "/v1/subscriptionAppStoreReviewScreenshots",
    createBody: {
      data: {
        type: "subscriptionAppStoreReviewScreenshots",
        attributes: { fileName, fileSize: data.length },
        relationships: { subscription: { data: { type: "subscriptions", id: subId } } },
      },
    },
  });
}

async function uploadReviewScreenshotForIap(iapId, filePath) {
  const data = await fs.readFile(filePath);
  const fileName = path.basename(filePath);
  return uploadReviewScreenshot({
    data, fileName,
    getExistingUrl: `/v2/inAppPurchases/${iapId}/appStoreReviewScreenshot`,
    deletePath: "/v1/inAppPurchaseAppStoreReviewScreenshots",
    createPath: "/v1/inAppPurchaseAppStoreReviewScreenshots",
    createBody: {
      data: {
        type: "inAppPurchaseAppStoreReviewScreenshots",
        attributes: { fileName, fileSize: data.length },
        relationships: { inAppPurchaseV2: { data: { type: "inAppPurchases", id: iapId } } },
      },
    },
  });
}

function resolveScreenshot(config, productId) {
  const p = (config.products || []).find(x => x.product_id === productId);
  const rel = p?.review_screenshot || config.review_screenshot;
  return rel ? path.join(ROOT, rel) : null;
}

// ---------- Main ----------
async function main() {
  const bundle = await resolveActiveBundle();
  const configPath = path.join(ROOT, "apps", bundle, "pricing.json");
  const config = JSON.parse(await fs.readFile(configPath, "utf8"));
  const appId = config.app_id;
  if (!appId) throw new Error(`no app_id in ${configPath}`);

  // Territories: full Apple catalog.
  const tList = await ascGetAll("/v1/territories", { limit: 200 });
  const allTerritories = tList.data.map(d => d.id);
  log(`Apple territories: ${allTerritories.length}`);

  // 1) Privacy URL
  if (config.app_info?.privacy_policy_url && !shouldSkip("privacy")) {
    log(`App-level Privacy URL → ${config.app_info.privacy_policy_url}`);
    await setAppInfoPrivacyUrl(appId, config.app_info.locale || "en-US", config.app_info.privacy_policy_url);
    ok(`Privacy URL set`);
  }

  // 2) Subscription groups + subscriptions
  for (const g of (config.subscription_groups || [])) {
    log(`Group: ${g.reference_name}`);
    const groupId = await ensureGroup(appId, g.reference_name, g.apple_id);
    if (!shouldSkip("group-localizations")) await upsertGroupLocalizations(groupId, g.localizations);

    for (const productId of (g.product_ids || [])) {
      const product = (config.products || []).find(p => p.product_id === productId);
      if (!product) { warn(`product ${productId} not in products[] — skipping`); continue; }
      log(`  Subscription: ${productId}`);
      const subId = await ensureSubscription(groupId, productId, product.reference_name, product.subscription_period);
      if (!shouldSkip("sub-localizations")) await upsertSubLocalizations(subId, product.localizations);
      if (!shouldSkip("availability")) {
        try {
          const changed = await setSubAvailability(subId, allTerritories);
          ok(`  Availability: ${changed ? "set all territories" : "already at all territories"}`);
        } catch (e) { warn(`  Availability: ${e.message}`); }
      }
      if (!shouldSkip("pricing")) {
        try {
          const posted = await setSubPrices(subId, product.base_price_usd, product.local_prices || {});
          const total = Object.keys(product.local_prices || {}).length || 175;
          ok(`  Country prices: ${posted} of ${total} updated, ${total - posted} already current @ $${product.base_price_usd} USD base`);
        } catch (e) { warn(`  Country prices: ${e.message}`); }
      }
      // Sync intro offers for every subscription product. pricing.json is the
      // source of truth — if `intro_offer` is absent, that means "no intro for
      // this product" and any existing Apple records get wiped. Recommended
      // workflow is "Pull from ASC" first so the config mirrors Apple before
      // any push; otherwise a fresh config would wipe offers set up via the
      // ASC web UI. The live stream prints `N deleted` so it's visible.
      if (!shouldSkip("intro-offers")) {
        try {
          const stats = await syncSubIntroOffers(
            subId,
            product.intro_offer || null,
            product.intro_offer_overrides || {},
            allTerritories,
          );
          ok(`  Intro offers: ${stats.created} created, ${stats.deleted} deleted, ${stats.unchanged} unchanged`);
        } catch (e) { warn(`  Intro offers: ${e.message}`); }
      }
      // Promo offers. Skip-mode: absent `promotional_offers` key = "don't
      // touch Apple side". Explicit empty array = "wipe all". This mirrors
      // review-screenshot semantics (asymmetry safe by default).
      if (product.promotional_offers !== undefined && !shouldSkip("promo-offers")) {
        try {
          const stats = await syncSubPromotionalOffers(subId, product.promotional_offers);
          if (!stats.skipped) {
            ok(`  Promo offers: ${stats.created} created, ${stats.repriced} repriced, ${stats.deleted} deleted, ${stats.unchanged} unchanged`);
          }
        } catch (e) { warn(`  Promo offers: ${e.message}`); }
      }
      if (!shouldSkip("screenshots")) {
        const shot = resolveScreenshot(config, productId);
        if (shot) {
          try {
            await fs.access(shot);
            const r = await uploadReviewScreenshotForSub(subId, shot);
            ok(`  Review screenshot ${r.action} (${path.basename(shot)})`);
          } catch (e) { warn(`  Review screenshot skipped: ${e.message}`); }
        }
      }
    }
  }

  // 3) Non-subscription IAPs
  const groupedPids = new Set((config.subscription_groups || []).flatMap(g => g.product_ids || []));
  const nonSub = (config.products || []).filter(p => p.type !== "subscription" && !groupedPids.has(p.product_id));
  for (const product of nonSub) {
    log(`IAP: ${product.product_id} (${product.type})`);
    const iapId = await ensureIap(appId, product.product_id, product.reference_name, product.type);
    if (!shouldSkip("iap-localizations")) await upsertIapLocalizations(iapId, product.localizations);
    if (!shouldSkip("availability")) {
      try {
        const changed = await setIapAvailability(iapId, allTerritories);
        ok(`Availability: ${changed ? "set all territories" : "already at all territories"}`);
      } catch (e) { warn(`Availability: ${e.message}`); }
    }
    if (!shouldSkip("pricing")) {
      try {
        const n = await setIapPriceSchedule(iapId, product.base_price_usd, product.local_prices || {});
        const total = Object.keys(product.local_prices || {}).length + 1; // +1 for USA base
        if (n === 0) {
          ok(`Price schedule: already current ($${product.base_price_usd} USD base, ${total} prices)`);
        } else {
          ok(`Price schedule updated: ${n} prices written @ $${product.base_price_usd} USD base`);
        }
      } catch (e) { warn(`Price schedule: ${e.message}`); }
    }
    if (!shouldSkip("screenshots")) {
      const shot = resolveScreenshot(config, product.product_id);
      if (shot) {
        try {
          await fs.access(shot);
          const r = await uploadReviewScreenshotForIap(iapId, shot);
          ok(`Review screenshot ${r.action} (${path.basename(shot)})`);
        } catch (e) { warn(`Review screenshot skipped: ${e.message}`); }
      }
    }
  }

  log(`Done.`);
}

// Build a structured dry-run plan: read current state from Apple + the local
// config, compute diffs per category, return JSON. No writes. Categories are
// the granularity of the push-skip UI control:
//   privacy, product-create, group-localizations, sub-localizations,
//   iap-localizations, availability, pricing, intro-offers, promo-offers,
//   screenshots
//
// For each category the entry has { ops: [{ kind, target, detail }, ...] }
// where kind ∈ { create, update, delete, skip } and target is a short label.
// The UI groups by category, shows total counts, and uses individual op
// details for "Delete promo offer X" type rows that need explicit opt-in.
export async function buildPushPlan(configPath) {
  const config = JSON.parse(await fs.readFile(configPath, "utf8"));
  const appId = config.app_id;
  if (!appId) throw new Error(`no app_id in ${configPath}`);

  const plan = {
    privacy: { ops: [] },
    "product-create": { ops: [] },
    "group-localizations": { ops: [] },
    "sub-localizations": { ops: [] },
    "iap-localizations": { ops: [] },
    availability: { ops: [] },
    pricing: { ops: [] },
    "intro-offers": { ops: [] },
    "promo-offers": { ops: [] },
    screenshots: { ops: [] },
  };

  // Privacy URL.
  if (config.app_info?.privacy_policy_url) {
    plan.privacy.ops.push({ kind: "update", target: "app-level Privacy URL", detail: config.app_info.privacy_policy_url });
  }

  // Groups / subscriptions / IAPs — we only describe at a coarse level here.
  for (const g of (config.subscription_groups || [])) {
    plan["product-create"].ops.push({ kind: "ensure", target: `group "${g.reference_name}"`, detail: "ensured + rename if needed" });
    if (g.localizations && Object.keys(g.localizations).length) {
      plan["group-localizations"].ops.push({ kind: "update", target: g.reference_name, detail: `${Object.keys(g.localizations).length} locale(s)` });
    }
    for (const productId of (g.product_ids || [])) {
      const product = (config.products || []).find(p => p.product_id === productId);
      if (!product) continue;
      plan["product-create"].ops.push({ kind: "ensure", target: `sub "${productId}"`, detail: product.subscription_period });
      const locCount = Object.keys(product.localizations || {}).length;
      if (locCount) plan["sub-localizations"].ops.push({ kind: "update", target: productId, detail: `${locCount} locale(s)` });
      plan.availability.ops.push({ kind: "update", target: productId, detail: "all territories" });
      const lpCount = Object.keys(product.local_prices || {}).length;
      plan.pricing.ops.push({ kind: "update", target: productId, detail: `$${product.base_price_usd} USD base, ${lpCount} country overrides` });
      if (product.intro_offer) {
        const ov = Object.keys(product.intro_offer_overrides || {}).length;
        plan["intro-offers"].ops.push({ kind: "update", target: productId, detail: `${product.intro_offer.mode}/${product.intro_offer.duration} +${ov} overrides` });
      } else if (product.intro_offer_overrides) {
        plan["intro-offers"].ops.push({ kind: "update", target: productId, detail: `${Object.keys(product.intro_offer_overrides).length} overrides only` });
      }
      // Promo offers — always read from Apple so the user sees stale entries
      // even when the local config has no `promotional_offers` key (which means
      // push would skip the category entirely). Three flavors:
      //   key present, has entries → real diff (create/update/delete/error)
      //   key present, empty []    → wipe all (delete every existing)
      //   key absent (undefined)   → skip — surface existing as informational "skip" ops
      try {
        // findSubId needs the *group* id, not the app id. Locate it via the
        // local config's apple_id (set by pull) or by reference name lookup.
        let groupForLookup = g.apple_id || null;
        if (!groupForLookup) {
          const gid = await findGroupId(appId, g.reference_name);
          groupForLookup = gid?.id || null;
        }
        const subForLookup = groupForLookup ? await findSubId(groupForLookup, productId) : null;
        if (subForLookup?.id) {
          const existingResp = await ascGetAll(`/v1/subscriptions/${subForLookup.id}/promotionalOffers`, { limit: 200 });
          const existingByCode = new Map();
          for (const d of existingResp.data || []) {
            if (d.attributes?.offerCode) existingByCode.set(d.attributes.offerCode, d);
          }
          const skipMode = product.promotional_offers === undefined;
          const desiredByCode = new Map((product.promotional_offers || []).map(o => [o.offer_code, o]));
          for (const [code, want] of desiredByCode) {
            const have = existingByCode.get(code);
            if (!have) {
              plan["promo-offers"].ops.push({ kind: "create", target: `${productId} / ${code}`, detail: `${want.offer_mode} ${want.duration} × ${want.number_of_periods || 1}` });
            } else {
              const a = have.attributes || {};
              const immutableMismatch =
                a.name !== (want.name || code) ||
                a.duration !== want.duration ||
                (a.numberOfPeriods || 1) !== (want.number_of_periods || 1) ||
                a.offerMode !== want.offer_mode;
              if (immutableMismatch) {
                plan["promo-offers"].ops.push({ kind: "error", target: `${productId} / ${code}`, detail: "immutable attrs changed — Apple reserves offerCode/name after delete; rename to a new offer_code" });
              } else {
                plan["promo-offers"].ops.push({ kind: "update", target: `${productId} / ${code}`, detail: "replace prices" });
              }
            }
          }
          for (const [code, have] of existingByCode) {
            if (desiredByCode.has(code)) continue;
            if (skipMode) {
              // Key absent locally → push WON'T touch this offer. Show as info
              // so the user can decide to pull-first or add it to the config.
              plan["promo-offers"].ops.push({ kind: "skip", target: `${productId} / ${code}`, detail: `exists only on Apple (pull to import, or add locally to manage)` });
            } else {
              plan["promo-offers"].ops.push({ kind: "delete", target: `${productId} / ${code}`, detail: `${have.attributes?.offerMode || ""} (currently in Apple)` });
            }
          }
        }
      } catch (e) { /* fall through; no per-offer detail */ }
      if (resolveScreenshot(config, productId)) {
        plan.screenshots.ops.push({ kind: "update", target: productId, detail: "local file → Apple (diff by checksum)" });
      }
    }
  }
  // Non-sub IAPs.
  const groupedPids = new Set((config.subscription_groups || []).flatMap(g => g.product_ids || []));
  const nonSub = (config.products || []).filter(p => p.type !== "subscription" && !groupedPids.has(p.product_id));
  for (const product of nonSub) {
    plan["product-create"].ops.push({ kind: "ensure", target: `iap "${product.product_id}"`, detail: product.type });
    const locCount = Object.keys(product.localizations || {}).length;
    if (locCount) plan["iap-localizations"].ops.push({ kind: "update", target: product.product_id, detail: `${locCount} locale(s)` });
    plan.availability.ops.push({ kind: "update", target: product.product_id, detail: "all territories" });
    plan.pricing.ops.push({ kind: "update", target: product.product_id, detail: `$${product.base_price_usd} USD base` });
    if (resolveScreenshot(config, product.product_id)) {
      plan.screenshots.ops.push({ kind: "update", target: product.product_id, detail: "local file → Apple (diff by checksum)" });
    }
  }
  return plan;
}

// Categories the user can skip via PUSH_SKIP env (comma-separated).
const SKIP_SET = new Set((process.env.PUSH_SKIP || "").split(",").map(s => s.trim()).filter(Boolean));
function shouldSkip(cat) {
  if (!SKIP_SET.size) return false;
  if (SKIP_SET.has(cat)) { warn(`  SKIP ${cat} (excluded by PUSH_SKIP)`); return true; }
  return false;
}
// Export so the server can wire it without re-parsing argv.
export { SKIP_SET, shouldSkip };

// Run main only when executed directly, so importing this module (e.g. for
// `syncSubIntroOffers` in tests/UI) doesn't trigger a real push.
if (import.meta.url === `file://${process.argv[1]}`) {
  // --plan-only: emit JSON plan to stdout, no writes.
  const planOnly = process.argv.includes("--plan-only");
  if (planOnly) {
    (async () => {
      const bundle = await resolveActiveBundle();
      const configPath = path.join(ROOT, "apps", bundle, "pricing.json");
      const plan = await buildPushPlan(configPath);
      // Print JSON last so any console.warn surface in stderr does not corrupt output.
      process.stdout.write(JSON.stringify({ plan, bundle }) + "\n");
    })().catch(e => { console.error(`plan failed: ${e.message}`); process.exit(1); });
  } else {
    main().catch(e => { console.error(`push failed: ${e.message}`); process.exit(1); });
  }
}
