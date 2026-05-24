#!/usr/bin/env node
/**
 * Local web UI for editing pricing.json + pushing setup to ASC.
 *
 * Run: node scripts/pricing_ui.mjs
 * Opens http://127.0.0.1:8765 in your browser.
 *
 * Endpoints:
 *   GET  /                   serve UI
 *   GET  /api/pricing        return current pricing.json
 *   POST /api/save           write tiers/products/groups/app_info,
 *                            run regen, return updated doc
 *   POST /api/screenshot     multipart upload; saves under appicon/, returns path
 *   POST /api/push           run scripts/push_asc.mjs, return stdout+stderr+ok
 *   GET  /files/<path>       serve image files from project root (read-only)
 */

import http from "node:http";
import fs from "node:fs/promises";
import { createReadStream } from "node:fs";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { ascGet, ascGetAll } from "./asc_api.mjs";
import { pullFromAsc, mergeAscIntoDoc, diffDocs } from "./pull_asc.mjs";
import { regen as regenPricing } from "./regen_pricing.mjs";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = 8765;
const ROOT = path.resolve(__dirname, "..");
const HTML = path.join(__dirname, "pricing_ui.html");
const PUSH = path.join(__dirname, "push_asc.mjs");
const FETCH_TIERS = path.join(__dirname, "fetch_apple_tiers.mjs");
const APPICON = path.join(ROOT, "appicon");
const APPS_DIR = path.join(ROOT, "apps");
const CURRENT_APP_FILE = path.join(ROOT, ".current-app");
const HISTORY_DIR = path.join(ROOT, ".pricing_history");
const HISTORY_MAX = 30;
const PRESETS_DIR = path.join(ROOT, "presets");
const DEFAULT_PRESET_FILE = path.join(ROOT, ".default-preset");
const TEMPLATES_DIR = path.join(ROOT, "templates");
const DEFAULT_TEMPLATE_FILE = path.join(ROOT, ".default-template");

// Loaded once at startup. Derived from whatever preset .default-preset points to.
let DEFAULT_TIERS = null;
let DEFAULT_PRICING = null;

// Cached preview doc for the "no active app" state — built lazily by running
// regen on a blank template once, then served until the server restarts.
// Includes computed fx_to_usd + coefficient for all 175 countries, no products.
let EMPTY_PREVIEW = null;
let EMPTY_PREVIEW_BUILDING = null;

async function buildEmptyPreview() {
  if (EMPTY_PREVIEW) return EMPTY_PREVIEW;
  if (EMPTY_PREVIEW_BUILDING) return EMPTY_PREVIEW_BUILDING;
  EMPTY_PREVIEW_BUILDING = (async () => {
    const doc = buildAppTemplate({}); // has DEFAULT_TIERS + DEFAULT_PRICING skeleton
    if (!DEFAULT_TIERS || !DEFAULT_PRICING) { EMPTY_PREVIEW = doc; return doc; }
    const tmpPath = path.join(ROOT, ".empty-preview-pricing.json");
    await fs.writeFile(tmpPath, JSON.stringify(doc, null, 2), "utf8");
    try {
      await regenPricing({ pricingPath: tmpPath });
      EMPTY_PREVIEW = JSON.parse(await fs.readFile(tmpPath, "utf8"));
    } catch (e) {
      console.warn(`empty-preview regen failed: ${e.message} — falling back to plain skeleton`);
      EMPTY_PREVIEW = doc;
    } finally {
      try { await fs.unlink(tmpPath); } catch {}
    }
    return EMPTY_PREVIEW;
  })();
  const r = await EMPTY_PREVIEW_BUILDING;
  EMPTY_PREVIEW_BUILDING = null;
  return r;
}

// Pricing files live under apps/<bundle>/pricing.json (one per app).
// The "active" app is the one whose bundle id is in .current-app —
// regen_pricing.mjs and push_asc.mjs read this same file to know what to operate on.
async function readActiveAppId() {
  try {
    const s = (await fs.readFile(CURRENT_APP_FILE, "utf8")).trim();
    if (s && /^[a-zA-Z0-9._:-]+$/.test(s)) return s;
  } catch {}
  // Fallback: pick first dir under apps/, write it as current.
  try {
    const entries = await fs.readdir(APPS_DIR, { withFileTypes: true });
    const first = entries.find(e => e.isDirectory());
    if (first) {
      await fs.writeFile(CURRENT_APP_FILE, first.name + "\n", "utf8");
      return first.name;
    }
  } catch {}
  return null;
}

async function setActiveAppId(bundleId) {
  if (!bundleId || !/^[a-zA-Z0-9._:-]+$/.test(bundleId)) throw new Error("invalid bundle_id");
  await fs.writeFile(CURRENT_APP_FILE, bundleId + "\n", "utf8");
}

function appPricingPath(bundleId) {
  return path.join(APPS_DIR, bundleId, "pricing.json");
}

// Active "thing" can be either a real app (`<bundle_id>`) or a template
// (`template:<slug>`). Templates have no pricing/tiers/availability — just
// products + subscription_groups — but live behind the same active-selection
// machinery so the UI can edit them through the same product cards.
function parseActiveId(raw) {
  if (typeof raw !== "string") return null;
  if (raw.startsWith("template:")) return { kind: "template", slug: raw.slice("template:".length) };
  if (raw) return { kind: "app", bundle_id: raw };
  return null;
}

async function getActivePricingPath() {
  const id = await readActiveAppId();
  const parsed = parseActiveId(id);
  if (!parsed) throw new Error("no active app");
  if (parsed.kind === "template") return templatePath(parsed.slug);
  return appPricingPath(parsed.bundle_id);
}

// Wrap a raw template into an app-shaped doc the UI/handler code can edit
// uniformly. The `_type: "template"` flag tells save() to round-trip back to the
// template file instead of pricing.json.
function templateAsDoc(slug, template) {
  return {
    _type: "template",
    _template_slug: slug,
    app_id: "",
    bundle_id: `template:${slug}`,
    app_info: { locale: "en-US", privacy_policy_url: "" },
    review_screenshot: "",
    subscription_groups: template.subscription_groups || [],
    products: template.products || [],
    tiers: {},
    pricing: {},
    _meta: { name: template.name || slug, description: template.description || "" },
  };
}

function docAsTemplate(doc) {
  return {
    name: doc._meta?.name || doc._template_slug || "template",
    description: doc._meta?.description || "",
    subscription_groups: doc.subscription_groups || [],
    products: doc.products || [],
  };
}

function sendJson(res, status, payload) {
  const body = Buffer.from(JSON.stringify(payload), "utf8");
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": body.length,
    "Cache-Control": "no-store",
  });
  res.end(body);
}

async function readJson(req) {
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  if (chunks.length === 0) return {};
  return JSON.parse(Buffer.concat(chunks).toString("utf8"));
}

async function readRaw(req) {
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  return Buffer.concat(chunks);
}

// Run a .sh or .mjs script under cwd=ROOT. Resolves with {stdout, stderr}, rejects with {code, stdout, stderr}.
function runScript(scriptPath, timeoutMs = 600_000, env = {}) {
  return new Promise((resolve, reject) => {
    const out = [];
    const err = [];
    const isNode = scriptPath.endsWith(".mjs") || scriptPath.endsWith(".js");
    const cmd = isNode ? process.execPath : "bash";
    const args = isNode ? [scriptPath] : [scriptPath];
    const child = spawn(cmd, args, { cwd: ROOT, env: { ...process.env, ...env } });
    child.stdout.on("data", (d) => out.push(d));
    child.stderr.on("data", (d) => err.push(d));
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      reject({ code: -1, stderr: `script timed out (${timeoutMs}ms)`, stdout: Buffer.concat(out).toString("utf8") });
    }, timeoutMs);
    child.on("close", (code) => {
      clearTimeout(timer);
      const stdout = Buffer.concat(out).toString("utf8");
      const stderr = Buffer.concat(err).toString("utf8");
      if (code === 0) resolve({ stdout, stderr });
      else reject({ code, stdout, stderr });
    });
  });
}

// Strip ANSI escape codes for display in browser
function stripAnsi(s) {
  return s.replace(/\x1b\[[0-9;]*m/g, "");
}
// Parse multipart/form-data (very minimal — single file, no nested fields)
function parseMultipart(buffer, contentType) {
  const match = /boundary=(.+)$/.exec(contentType);
  if (!match) return null;
  const boundary = "--" + match[1];
  const boundaryBuf = Buffer.from(boundary);
  let idx = buffer.indexOf(boundaryBuf);
  if (idx === -1) return null;
  idx += boundaryBuf.length + 2; // skip CRLF after boundary
  const partEnd = buffer.indexOf(boundaryBuf, idx);
  if (partEnd === -1) return null;
  const part = buffer.slice(idx, partEnd - 2); // strip CRLF before next boundary
  // Headers end with \r\n\r\n
  const headerEnd = part.indexOf("\r\n\r\n");
  if (headerEnd === -1) return null;
  const headersText = part.slice(0, headerEnd).toString("utf8");
  const dataBuf = part.slice(headerEnd + 4);
  const filenameMatch = /filename="([^"]+)"/i.exec(headersText);
  if (!filenameMatch) return null;
  return { filename: filenameMatch[1], data: dataBuf };
}

// Snapshot the currently-active app's pricing.json before a destructive op.
// Filename: <bundle>__<iso-ts>.json so restore knows which app to target.
async function snapshotHistory() {
  try {
    const id = await readActiveAppId();
    if (!id) return; // nothing to snapshot
    await fs.mkdir(HISTORY_DIR, { recursive: true });
    const current = await fs.readFile(appPricingPath(id), "utf8");
    const ts = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
    await fs.writeFile(path.join(HISTORY_DIR, `${id}__${ts}.json`), current);
    // Prune to HISTORY_MAX entries globally (keep newest)
    const entries = (await fs.readdir(HISTORY_DIR))
      .filter((f) => f.endsWith(".json"))
      .sort();
    while (entries.length > HISTORY_MAX) {
      const oldest = entries.shift();
      try { await fs.unlink(path.join(HISTORY_DIR, oldest)); } catch {}
    }
  } catch (e) {
    console.warn(`history snapshot failed: ${e.message}`);
  }
}

// ---------- Presets ----------
// A preset is presets/<slug>.json with { name, description, countries[], tiers }.
// `.default-preset` (plain text) names the preset used to bootstrap new apps.
function presetPath(slug) {
  return path.join(PRESETS_DIR, slug + ".json");
}
function isValidSlug(s) { return typeof s === "string" && /^[a-z0-9._-]+$/i.test(s) && !s.startsWith("."); }

async function readDefaultPresetSlug() {
  try { return (await fs.readFile(DEFAULT_PRESET_FILE, "utf8")).trim() || null; }
  catch { return null; }
}

async function listPresets() {
  try {
    const entries = await fs.readdir(PRESETS_DIR);
    const out = [];
    for (const f of entries) {
      if (!f.endsWith(".json")) continue;
      const slug = f.slice(0, -5);
      try {
        const data = JSON.parse(await fs.readFile(path.join(PRESETS_DIR, f), "utf8"));
        const tierBuckets = Object.keys(data.tiers || {}).length;
        const tierCountries = Object.values(data.tiers || {}).flat().length;
        out.push({
          slug, name: data.name || slug, description: data.description || "",
          country_count: (data.countries || []).length,
          tier_country_count: tierCountries,
          tier_bucket_count: tierBuckets,
        });
      } catch {}
    }
    return out.sort((a, b) => a.slug.localeCompare(b.slug));
  } catch { return []; }
}

async function reloadDefaultsFromPreset() {
  const slug = await readDefaultPresetSlug();
  if (!slug) { DEFAULT_TIERS = null; DEFAULT_PRICING = null; return null; }
  try {
    const data = JSON.parse(await fs.readFile(presetPath(slug), "utf8"));
    DEFAULT_TIERS = data.tiers || {};
    const skel = {};
    for (const c of (data.countries || [])) {
      (skel[c.region] = skel[c.region] || []).push({
        country: c.country, iso2: c.iso2,
        name_ru: c.name_ru, name_en: c.name_en, currency: c.currency,
      });
    }
    DEFAULT_PRICING = skel;
    EMPTY_PREVIEW = null; // bakes the old default — invalidate
    return slug;
  } catch (e) {
    console.warn(`default preset "${slug}" unreadable: ${e.message}`);
    DEFAULT_TIERS = null; DEFAULT_PRICING = null;
    return null;
  }
}

// Apply a preset to a pricing doc: overwrite tiers (preserves products, groups, etc).
// Also wipes per-product local_prices so regen recomputes from the new coefficients —
// otherwise Pull-from-ASC values (or prior manual price edits) silently override them.
function applyPresetToDoc(doc, preset) {
  doc.tiers = JSON.parse(JSON.stringify(preset.tiers || {}));
  delete doc.overrides;
  for (const p of (doc.products || [])) delete p.local_prices;
  doc._index_strategy = { source: preset.name, applied_at: new Date().toISOString().slice(0, 10) };
  return doc;
}

// ---------- Product templates ----------
// A template is templates/<slug>.json with { name, description, products[],
// subscription_groups[] }. `product_id` in template entries may contain the
// `{bundle}` placeholder, which is substituted with the active app's bundle_id
// when the template is applied.
function templatePath(slug) {
  return path.join(TEMPLATES_DIR, slug + ".json");
}
async function readDefaultTemplateSlug() {
  try { return (await fs.readFile(DEFAULT_TEMPLATE_FILE, "utf8")).trim() || null; }
  catch { return null; }
}
async function listTemplates() {
  try {
    const out = [];
    for (const f of await fs.readdir(TEMPLATES_DIR)) {
      if (!f.endsWith(".json")) continue;
      const slug = f.slice(0, -5);
      try {
        const data = JSON.parse(await fs.readFile(path.join(TEMPLATES_DIR, f), "utf8"));
        out.push({
          slug, name: data.name || slug, description: data.description || "",
          product_count: (data.products || []).length,
          group_count: (data.subscription_groups || []).length,
        });
      } catch {}
    }
    return out.sort((a, b) => a.slug.localeCompare(b.slug));
  } catch { return []; }
}

// Substitute `{bundle}` in product_id and subscription_groups[].product_ids[].
function expandTemplate(template, bundleId) {
  const sub = (s) => typeof s === "string" ? s.replaceAll("{bundle}", bundleId) : s;
  return {
    products: (template.products || []).map(p => ({
      ...JSON.parse(JSON.stringify(p)),
      product_id: sub(p.product_id),
    })),
    subscription_groups: (template.subscription_groups || []).map(g => ({
      ...JSON.parse(JSON.stringify(g)),
      product_ids: (g.product_ids || []).map(sub),
    })),
  };
}

function applyTemplateToDoc(doc, template) {
  const bundleId = doc.bundle_id || "com.example.app";
  const { products, subscription_groups } = expandTemplate(template, bundleId);
  doc.products = products;
  doc.subscription_groups = subscription_groups;
  doc._template_applied = { source: template.name, applied_at: new Date().toISOString().slice(0, 10) };
  return doc;
}

// Minimal blank-template app. All fields optional — empty pricing.json is valid
// (no products, no groups). User adds products via UI later or via Pull from ASC.
function buildAppTemplate({ bundle_id, app_id, name, base_locale, privacy_url }) {
  if (bundle_id && !/^[a-zA-Z0-9._-]+$/.test(bundle_id)) return { error: "invalid bundle_id format" };
  if (!base_locale) base_locale = "en-US";
  return {
    app_id: app_id || "",
    bundle_id: bundle_id || "",
    _doc: "EDIT THIS: 'tiers' — move country between coefficient arrays. READ-ONLY: 'pricing' (regenerated by scripts/regen_pricing.mjs).",
    _sources: [],
    _last_regenerated: "",
    app_info: { locale: base_locale, privacy_policy_url: privacy_url || "" },
    review_screenshot: "",
    subscription_groups: [],
    products: [],
    // Deep-clone defaults so callers can mutate without affecting the cached preset.
    tiers: DEFAULT_TIERS ? JSON.parse(JSON.stringify(DEFAULT_TIERS)) : {},
    pricing: DEFAULT_PRICING ? JSON.parse(JSON.stringify(DEFAULT_PRICING)) : {},
    _meta: { name: name || "" },
  };
}

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url, `http://${req.headers.host}`);

    // --- Serve UI ---
    if (req.method === "GET" && (url.pathname === "/" || url.pathname === "/index.html")) {
      const body = await fs.readFile(HTML);
      res.writeHead(200, {
        "Content-Type": "text/html; charset=utf-8",
        "Content-Length": body.length,
        "Cache-Control": "no-store",
      });
      return res.end(body);
    }

    // --- Serve image files (for screenshot preview) ---
    if (req.method === "GET" && url.pathname.startsWith("/files/")) {
      const relPath = decodeURIComponent(url.pathname.slice("/files/".length));
      // Whitelist: must be inside appicon/ or other safe locations
      const safe = path.resolve(ROOT, relPath);
      if (!safe.startsWith(ROOT) || relPath.includes("..")) {
        res.writeHead(403); return res.end();
      }
      try {
        await fs.access(safe);
        const ext = path.extname(safe).toLowerCase();
        const mime = { ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".webp": "image/webp" }[ext] || "application/octet-stream";
        res.writeHead(200, { "Content-Type": mime, "Cache-Control": "no-store" });
        return createReadStream(safe).pipe(res);
      } catch {
        res.writeHead(404); return res.end();
      }
    }

    // --- GET pricing ---
    if (req.method === "GET" && url.pathname === "/api/pricing") {
      const id = await readActiveAppId();
      const parsed = parseActiveId(id);
      if (!parsed) return sendJson(res, 200, await buildEmptyPreview());
      if (parsed.kind === "template") {
        try {
          const tpl = JSON.parse(await fs.readFile(templatePath(parsed.slug), "utf8"));
          return sendJson(res, 200, templateAsDoc(parsed.slug, tpl));
        } catch {
          return sendJson(res, 200, await buildEmptyPreview());
        }
      }
      try {
        const doc = JSON.parse(await fs.readFile(appPricingPath(parsed.bundle_id), "utf8"));
        return sendJson(res, 200, doc);
      } catch {
        return sendJson(res, 200, await buildEmptyPreview());
      }
    }

    // --- GET presets: list available presets + which one is current default ---
    if (req.method === "GET" && url.pathname === "/api/presets") {
      const presets = await listPresets();
      const defaultSlug = await readDefaultPresetSlug();
      return sendJson(res, 200, { presets, default_slug: defaultSlug });
    }

    // --- POST presets/preview: dry-run apply — returns the preset's tiers and
    // name so the client can stage a draft (populate state.edits) and show diffs
    // before the user clicks Save. No disk write, no regen.
    if (req.method === "POST" && url.pathname === "/api/presets/preview") {
      const { slug } = await readJson(req).catch(() => ({}));
      if (!isValidSlug(slug)) return sendJson(res, 400, { error: "invalid slug" });
      let preset;
      try { preset = JSON.parse(await fs.readFile(presetPath(slug), "utf8")); }
      catch { return sendJson(res, 404, { error: `preset ${slug} not found` }); }
      return sendJson(res, 200, {
        ok: true,
        slug,
        name: preset.name || slug,
        tiers: preset.tiers || {},
      });
    }

    // --- POST presets/apply: replace active app's tiers from a preset ---
    if (req.method === "POST" && url.pathname === "/api/presets/apply") {
      const { slug } = await readJson(req).catch(() => ({}));
      if (!isValidSlug(slug)) return sendJson(res, 400, { error: "invalid slug" });
      const activeId = await readActiveAppId();
      if (!activeId) return sendJson(res, 400, { error: "no active app" });
      let preset;
      try { preset = JSON.parse(await fs.readFile(presetPath(slug), "utf8")); }
      catch { return sendJson(res, 404, { error: `preset ${slug} not found` }); }
      const docPath = appPricingPath(activeId);
      const doc = JSON.parse(await fs.readFile(docPath, "utf8"));
      await snapshotHistory();
      applyPresetToDoc(doc, preset);
      await fs.writeFile(docPath, JSON.stringify(doc, null, 2) + "\n", "utf8");
      try { await regenPricing({ pricingPath: docPath }); }
      catch (e) { return sendJson(res, 500, { error: "regen failed", details: e.message }); }
      const finalDoc = JSON.parse(await fs.readFile(docPath, "utf8"));
      return sendJson(res, 200, { ok: true, applied_preset: slug, doc: finalDoc });
    }

    // --- POST presets/save: snapshot active app's tiers as a named preset ---
    // Body: { slug, name?, description?, overwrite? }
    if (req.method === "POST" && url.pathname === "/api/presets/save") {
      const body = await readJson(req).catch(() => ({}));
      if (!isValidSlug(body.slug)) return sendJson(res, 400, { error: "slug must match [a-z0-9._-]+" });
      const activeId = await readActiveAppId();
      if (!activeId) return sendJson(res, 400, { error: "no active app to snapshot" });
      const doc = JSON.parse(await fs.readFile(appPricingPath(activeId), "utf8"));
      const target = presetPath(body.slug);
      try { await fs.access(target); if (!body.overwrite) return sendJson(res, 409, { error: `preset ${body.slug} already exists — pass overwrite:true` }); }
      catch {}
      // Build countries[] from the active doc's pricing rows (preserves region metadata).
      const countries = [];
      for (const [region, rows] of Object.entries(doc.pricing || {})) {
        for (const r of (rows || [])) {
          countries.push({ country: r.country, iso2: r.iso2, name_ru: r.name_ru, name_en: r.name_en, currency: r.currency, region });
        }
      }
      const preset = {
        name: body.name || body.slug,
        description: body.description || `Saved from ${activeId} on ${new Date().toISOString().slice(0, 10)}`,
        countries,
        tiers: doc.tiers || {},
      };
      await fs.writeFile(target, JSON.stringify(preset, null, 2) + "\n", "utf8");
      return sendJson(res, 200, { ok: true, slug: body.slug });
    }

    // --- POST presets/set-default: make a preset the default for new apps ---
    if (req.method === "POST" && url.pathname === "/api/presets/set-default") {
      const { slug } = await readJson(req).catch(() => ({}));
      if (!isValidSlug(slug)) return sendJson(res, 400, { error: "invalid slug" });
      try { await fs.access(presetPath(slug)); }
      catch { return sendJson(res, 404, { error: `preset ${slug} not found` }); }
      await fs.writeFile(DEFAULT_PRESET_FILE, slug + "\n", "utf8");
      await reloadDefaultsFromPreset();
      return sendJson(res, 200, { ok: true, default_slug: slug });
    }

    // --- POST presets/delete ---
    if (req.method === "POST" && url.pathname === "/api/presets/delete") {
      const { slug } = await readJson(req).catch(() => ({}));
      if (!isValidSlug(slug)) return sendJson(res, 400, { error: "invalid slug" });
      try { await fs.unlink(presetPath(slug)); }
      catch (e) { return sendJson(res, 404, { error: `preset ${slug} not found` }); }
      // If we deleted the default, fall back: pick first remaining preset or null.
      if ((await readDefaultPresetSlug()) === slug) {
        const remaining = await listPresets();
        if (remaining[0]) await fs.writeFile(DEFAULT_PRESET_FILE, remaining[0].slug + "\n", "utf8");
        else { try { await fs.unlink(DEFAULT_PRESET_FILE); } catch {} }
        await reloadDefaultsFromPreset();
      }
      return sendJson(res, 200, { ok: true });
    }

    // --- Product templates ---
    if (req.method === "GET" && url.pathname === "/api/templates") {
      const templates = await listTemplates();
      const defaultSlug = await readDefaultTemplateSlug();
      return sendJson(res, 200, { templates, default_slug: defaultSlug });
    }

    if (req.method === "POST" && url.pathname === "/api/templates/apply") {
      const { slug } = await readJson(req).catch(() => ({}));
      if (!isValidSlug(slug)) return sendJson(res, 400, { error: "invalid slug" });
      let template;
      try { template = JSON.parse(await fs.readFile(templatePath(slug), "utf8")); }
      catch { return sendJson(res, 404, { error: `template ${slug} not found` }); }

      // If there's no active app, create a draft one so the template has somewhere to
      // live. Products' `{bundle}` placeholder will resolve to the draft's bundle_id.
      let activeId = await readActiveAppId();
      let createdDraft = false;
      if (!activeId) {
        const ts = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
        const draftBundle = `_draft_${ts}`;
        const newDoc = buildAppTemplate({ bundle_id: draftBundle });
        const filePath = appPricingPath(draftBundle);
        await fs.mkdir(path.dirname(filePath), { recursive: true });
        await fs.writeFile(filePath, JSON.stringify(newDoc, null, 2) + "\n", "utf8");
        await setActiveAppId(draftBundle);
        activeId = draftBundle;
        createdDraft = true;
      }
      const docPath = appPricingPath(activeId);
      const doc = JSON.parse(await fs.readFile(docPath, "utf8"));
      if (!createdDraft) await snapshotHistory();
      applyTemplateToDoc(doc, template);
      await fs.writeFile(docPath, JSON.stringify(doc, null, 2) + "\n", "utf8");
      let unassigned = [];
      try { ({ unassigned = [] } = await regenPricing({ pricingPath: docPath })); }
      catch (e) { return sendJson(res, 500, { error: "regen failed", details: e.message }); }
      const finalDoc = JSON.parse(await fs.readFile(docPath, "utf8"));
      return sendJson(res, 200, {
        ok: true,
        applied_template: slug,
        created_draft: createdDraft ? activeId : null,
        doc: { ...finalDoc, _unassigned: unassigned },
      });
    }

    // Save active app's products[] + subscription_groups[] as a template.
    // product_id values are rewritten back to `{bundle}.<suffix>` so the saved
    // template stays bundle-agnostic and applies cleanly to other apps.
    if (req.method === "POST" && url.pathname === "/api/templates/save") {
      const body = await readJson(req).catch(() => ({}));
      if (!isValidSlug(body.slug)) return sendJson(res, 400, { error: "slug must match [a-z0-9._-]+" });
      const activeId = await readActiveAppId();
      if (!activeId) return sendJson(res, 400, { error: "no active app to snapshot" });
      const doc = JSON.parse(await fs.readFile(appPricingPath(activeId), "utf8"));
      const bundleId = doc.bundle_id || "";
      const target = templatePath(body.slug);
      try { await fs.access(target); if (!body.overwrite) return sendJson(res, 409, { error: `template ${body.slug} already exists — pass overwrite:true` }); }
      catch {}
      const rebase = (s) => bundleId && typeof s === "string" && s.startsWith(bundleId + ".")
        ? "{bundle}." + s.slice(bundleId.length + 1) : s;
      const products = (doc.products || []).map(p => {
        const { local_prices, asc_prices, ...rest } = p;
        return { ...rest, product_id: rebase(p.product_id) };
      });
      const subscription_groups = (doc.subscription_groups || []).map(g => ({
        ...g,
        product_ids: (g.product_ids || []).map(rebase),
      }));
      const template = {
        name: body.name || body.slug,
        description: body.description || `Saved from ${activeId} on ${new Date().toISOString().slice(0, 10)}`,
        subscription_groups,
        products,
      };
      await fs.mkdir(TEMPLATES_DIR, { recursive: true });
      await fs.writeFile(target, JSON.stringify(template, null, 2) + "\n", "utf8");
      return sendJson(res, 200, { ok: true, slug: body.slug });
    }

    if (req.method === "POST" && url.pathname === "/api/templates/set-default") {
      const { slug } = await readJson(req).catch(() => ({}));
      if (!isValidSlug(slug)) return sendJson(res, 400, { error: "invalid slug" });
      try { await fs.access(templatePath(slug)); }
      catch { return sendJson(res, 404, { error: `template ${slug} not found` }); }
      await fs.writeFile(DEFAULT_TEMPLATE_FILE, slug + "\n", "utf8");
      return sendJson(res, 200, { ok: true, default_slug: slug });
    }

    // Export raw template JSON for download.
    if (req.method === "GET" && url.pathname.startsWith("/api/templates/raw/")) {
      const slug = url.pathname.slice("/api/templates/raw/".length);
      if (!isValidSlug(slug)) return sendJson(res, 400, { error: "invalid slug" });
      try {
        const body = await fs.readFile(templatePath(slug), "utf8");
        res.writeHead(200, {
          "Content-Type": "application/json; charset=utf-8",
          "Content-Disposition": `attachment; filename="${slug}.template.json"`,
          "Cache-Control": "no-store",
        });
        return res.end(body);
      } catch { return sendJson(res, 404, { error: `template ${slug} not found` }); }
    }

    // Import a template from uploaded JSON (multipart). Optional ?slug=… overrides
    // the slug; otherwise it's derived from the filename or from the JSON's `name`.
    if (req.method === "POST" && url.pathname === "/api/templates/import") {
      const buf = await readRaw(req);
      const ct = req.headers["content-type"] || "";
      const file = parseMultipart(buf, ct);
      if (!file) return sendJson(res, 400, { error: "expected multipart/form-data with 'file'" });
      let parsed;
      try { parsed = JSON.parse(file.data.toString("utf8")); }
      catch (e) { return sendJson(res, 400, { error: `not valid JSON: ${e.message}` }); }
      // Validate minimal shape.
      if (!Array.isArray(parsed.products) && !Array.isArray(parsed.subscription_groups)) {
        return sendJson(res, 400, { error: "JSON must include products[] or subscription_groups[]" });
      }
      const querySlug = url.searchParams.get("slug");
      const fileSlug = file.filename.replace(/\.template\.json$|\.json$/i, "").replace(/[^a-z0-9._-]/gi, "-");
      const slug = querySlug || fileSlug || (parsed.name || "imported").toLowerCase().replace(/[^a-z0-9._-]+/g, "-");
      if (!isValidSlug(slug)) return sendJson(res, 400, { error: "could not derive valid slug" });
      const target = templatePath(slug);
      const overwrite = url.searchParams.get("overwrite") === "1";
      try { await fs.access(target); if (!overwrite) return sendJson(res, 409, { error: `template ${slug} already exists` }); }
      catch {}
      // Persist with defaults filled in for missing fields.
      const out = {
        name: parsed.name || slug,
        description: parsed.description || `Imported on ${new Date().toISOString().slice(0, 10)}`,
        subscription_groups: parsed.subscription_groups || [],
        products: parsed.products || [],
      };
      await fs.mkdir(TEMPLATES_DIR, { recursive: true });
      await fs.writeFile(target, JSON.stringify(out, null, 2) + "\n", "utf8");
      return sendJson(res, 200, { ok: true, slug });
    }

    // Create an empty template without requiring an active app.
    // Body: { slug, name?, description? }
    if (req.method === "POST" && url.pathname === "/api/templates/create-empty") {
      const body = await readJson(req).catch(() => ({}));
      if (!isValidSlug(body.slug)) return sendJson(res, 400, { error: "slug must match [a-z0-9._-]+" });
      const target = templatePath(body.slug);
      try { await fs.access(target); if (!body.overwrite) return sendJson(res, 409, { error: `template ${body.slug} already exists` }); }
      catch {}
      const tpl = {
        name: body.name || body.slug,
        description: body.description || `Empty template created on ${new Date().toISOString().slice(0, 10)}`,
        subscription_groups: [],
        products: [],
      };
      await fs.mkdir(TEMPLATES_DIR, { recursive: true });
      await fs.writeFile(target, JSON.stringify(tpl, null, 2) + "\n", "utf8");
      return sendJson(res, 200, { ok: true, slug: body.slug });
    }

    if (req.method === "POST" && url.pathname === "/api/templates/delete") {
      const { slug } = await readJson(req).catch(() => ({}));
      if (!isValidSlug(slug)) return sendJson(res, 400, { error: "invalid slug" });
      try { await fs.unlink(templatePath(slug)); }
      catch { return sendJson(res, 404, { error: `template ${slug} not found` }); }
      if ((await readDefaultTemplateSlug()) === slug) {
        try { await fs.unlink(DEFAULT_TEMPLATE_FILE); } catch {}
      }
      return sendJson(res, 200, { ok: true });
    }

    // --- GET tiers (Apple price-point catalog per currency, for client-side preview snap) ---
    // Auto-runs fetch_apple_tiers.mjs on first call if cache is missing. May block
    // ~30s while fetcher pulls per-currency tier lists. Subsequent calls
    // serve the cache directly. The cache lives at .pricing_cache_tiers.json.
    if (req.method === "GET" && url.pathname === "/api/tiers") {
      const cachePath = path.join(ROOT, ".pricing_cache_tiers.json");
      try { await fs.access(cachePath); }
      catch {
        try {
          await runScript(FETCH_TIERS, 300_000);
        } catch (e) {
          console.warn("fetch_apple_tiers.mjs failed:", e.stderr || e.code);
        }
      }
      try {
        const data = await fs.readFile(cachePath, "utf8");
        return sendJson(res, 200, JSON.parse(data));
      } catch {
        return sendJson(res, 200, {});
      }
    }

    // --- POST save ---
    if (req.method === "POST" && url.pathname === "/api/save") {
      let payload;
      try { payload = await readJson(req); }
      catch (e) { return sendJson(res, 400, { error: `invalid JSON: ${e.message}` }); }

      const rawId = await readActiveAppId();
      const parsedActive = parseActiveId(rawId);
      if (!parsedActive) return sendJson(res, 400, { error: "no active app to save to" });

      // Template save: write products + groups back to templates/<slug>.json.
      // Templates have no pricing/tiers/availability — nothing to regen.
      if (parsedActive.kind === "template") {
        const tPath = templatePath(parsedActive.slug);
        const current = JSON.parse(await fs.readFile(tPath, "utf8"));
        if (Array.isArray(payload.products)) current.products = payload.products;
        if (Array.isArray(payload.subscription_groups)) current.subscription_groups = payload.subscription_groups;
        if (payload._meta?.name) current.name = payload._meta.name;
        if (payload._meta?.description != null) current.description = payload._meta.description;
        await fs.writeFile(tPath, JSON.stringify(current, null, 2) + "\n", "utf8");
        return sendJson(res, 200, templateAsDoc(parsedActive.slug, current));
      }

      const oldBundle = parsedActive.bundle_id;
      const current = JSON.parse(await fs.readFile(appPricingPath(oldBundle), "utf8"));

      // Merge fields. Everything the UI sends is authoritative for that field.
      if (payload.tiers) current.tiers = payload.tiers;
      delete current.overrides; // legacy field — no longer used
      if (Array.isArray(payload.products)) current.products = payload.products;
      if (Array.isArray(payload.subscription_groups)) current.subscription_groups = payload.subscription_groups;
      if (payload.app_info) current.app_info = payload.app_info;
      if (typeof payload.review_screenshot === "string") current.review_screenshot = payload.review_screenshot;
      if (typeof payload.app_id === "string") current.app_id = payload.app_id;
      if (typeof payload.bundle_id === "string" && /^[a-zA-Z0-9._-]+$/.test(payload.bundle_id)) {
        current.bundle_id = payload.bundle_id;
      }
      // Tag `_index_strategy` (which preset is now active) — sent by the client
      // when a preset preview is being committed via save.
      if (payload._index_strategy && typeof payload._index_strategy.source === "string") {
        current._index_strategy = {
          source: payload._index_strategy.source,
          applied_at: payload._index_strategy.applied_at || new Date().toISOString().slice(0, 10),
        };
      }

      await snapshotHistory();

      // Handle rename: if bundle_id changed, move the app dir.
      const newBundle = current.bundle_id;
      if (newBundle && newBundle !== oldBundle) {
        const newDir = path.join(APPS_DIR, newBundle);
        try { await fs.access(newDir); return sendJson(res, 409, { error: `app dir ${newBundle} already exists` }); }
        catch { /* not exists — ok */ }
        await fs.mkdir(newDir, { recursive: true });
        try { await fs.rm(path.join(APPS_DIR, oldBundle), { recursive: true, force: true }); } catch {}
        await setActiveAppId(newBundle);
      }
      const writePath = appPricingPath(newBundle || oldBundle);
      await fs.mkdir(path.dirname(writePath), { recursive: true });
      await fs.writeFile(writePath, JSON.stringify(current, null, 2) + "\n", "utf8");

      let unassigned = [];
      try { ({ unassigned = [] } = await regenPricing({ pricingPath: writePath })); }
      catch (e) { return sendJson(res, 500, { error: "regen failed", details: e.message }); }
      const after = JSON.parse(await fs.readFile(writePath, "utf8"));
      return sendJson(res, 200, { ...after, _unassigned: unassigned });
    }

    // --- POST apps/delete ---
    // If deleting the active app, .current-app falls back to the first remaining dir.
    if (req.method === "POST" && url.pathname === "/api/apps/delete") {
      const { bundle_id } = await readJson(req).catch(() => ({}));
      if (!bundle_id || !/^[a-zA-Z0-9._-]+$/.test(bundle_id)) {
        return sendJson(res, 400, { error: "invalid bundle_id" });
      }
      const appDir = path.join(APPS_DIR, bundle_id);
      try { await fs.rm(appDir, { recursive: true, force: true }); }
      catch (e) { return sendJson(res, 500, { error: `delete failed: ${e.message}` }); }
      const active = await readActiveAppId();
      if (active === bundle_id) {
        try { await fs.unlink(CURRENT_APP_FILE); } catch {}
        await readActiveAppId(); // re-pick fallback
      }
      return sendJson(res, 200, { ok: true });
    }

    // --- GET apps ---
    if (req.method === "GET" && url.pathname === "/api/apps") {
      const activeId = await readActiveAppId();
      const apps = [];
      try {
        const entries = await fs.readdir(APPS_DIR, { withFileTypes: true });
        for (const e of entries) {
          if (!e.isDirectory()) continue;
          const filePath = path.join(APPS_DIR, e.name, "pricing.json");
          try {
            const data = JSON.parse(await fs.readFile(filePath, "utf8"));
            apps.push({
              bundle_id: data.bundle_id ?? e.name,
              app_id: data.app_id ?? "",
              folder: e.name,
              product_count: (data.products || []).length,
              last_regenerated: data._last_regenerated ?? "",
            });
          } catch {}
        }
      } catch {}
      // Also surface templates so the UI can switch into "edit template" mode.
      const templates = [];
      try {
        for (const t of await listTemplates()) {
          templates.push({
            bundle_id: `template:${t.slug}`,
            app_id: "",
            folder: t.slug,
            product_count: t.product_count,
            last_regenerated: "",
            is_template: true,
            template_name: t.name,
          });
        }
      } catch {}
      return sendJson(res, 200, { active_bundle_id: activeId, apps: [...apps, ...templates] });
    }

    // --- POST import (replace the *active* app's pricing.json with uploaded file) ---
    // Import always lands in the currently-active app dir; if you want a separate slot,
    // create a new app first then import.
    if (req.method === "POST" && url.pathname === "/api/import") {
      const buf = await readRaw(req);
      const ct = req.headers["content-type"] || "";
      const file = parseMultipart(buf, ct);
      if (!file) return sendJson(res, 400, { error: "expected multipart/form-data with 'file'" });
      let parsed;
      try { parsed = JSON.parse(file.data.toString("utf8")); }
      catch (e) { return sendJson(res, 400, { error: `not valid JSON: ${e.message}` }); }
      if (!parsed.bundle_id || !Array.isArray(parsed.products)) {
        return sendJson(res, 400, { error: "missing bundle_id or products array" });
      }
      // The imported file dictates the bundle. If it differs from current active,
      // we move into apps/<imported-bundle>/ and update .current-app.
      await snapshotHistory();
      const targetBundle = parsed.bundle_id;
      const targetPath = appPricingPath(targetBundle);
      await fs.mkdir(path.dirname(targetPath), { recursive: true });
      await fs.writeFile(targetPath, JSON.stringify(parsed, null, 2) + "\n", "utf8");
      await setActiveAppId(targetBundle);
      try { await regenPricing({ pricingPath: targetPath }); }
      catch (e) { return sendJson(res, 500, { error: "regen failed", details: e.message }); }
      const after = JSON.parse(await fs.readFile(targetPath, "utf8"));
      return sendJson(res, 200, after);
    }

    // --- POST apps/load (switch to a saved app or template) ---
    if (req.method === "POST" && url.pathname === "/api/apps/load") {
      const { bundle_id } = await readJson(req).catch(() => ({}));
      if (!bundle_id || !/^[a-zA-Z0-9._:-]+$/.test(bundle_id)) {
        return sendJson(res, 400, { error: "invalid bundle_id" });
      }
      const parsed = parseActiveId(bundle_id);
      if (parsed?.kind === "template") {
        if (!isValidSlug(parsed.slug)) return sendJson(res, 400, { error: "invalid template slug" });
        const src = templatePath(parsed.slug);
        try { await fs.access(src); }
        catch { return sendJson(res, 404, { error: `templates/${parsed.slug}.json not found` }); }
        await setActiveAppId(bundle_id);
        const tpl = JSON.parse(await fs.readFile(src, "utf8"));
        return sendJson(res, 200, templateAsDoc(parsed.slug, tpl));
      }
      const src = appPricingPath(bundle_id);
      try { await fs.access(src); }
      catch { return sendJson(res, 404, { error: `apps/${bundle_id}/pricing.json not found` }); }
      await setActiveAppId(bundle_id);
      const doc = JSON.parse(await fs.readFile(src, "utf8"));
      return sendJson(res, 200, doc);
    }

    // --- POST apps/create (wizard) ---
    if (req.method === "POST" && url.pathname === "/api/apps/create") {
      const body = await readJson(req).catch(() => ({}));
      const newDoc = buildAppTemplate(body);
      if (newDoc.error) return sendJson(res, 400, { error: newDoc.error });

      // Empty bundle_id → assign a draft slug so we still have a folder name.
      if (!newDoc.bundle_id) {
        const ts = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
        newDoc.bundle_id = `_draft_${ts}`;
      }
      const filePath = appPricingPath(newDoc.bundle_id);
      try {
        await fs.access(filePath);
        return sendJson(res, 409, { error: `App ${newDoc.bundle_id} already exists` });
      } catch { /* ok */ }
      await fs.mkdir(path.dirname(filePath), { recursive: true });
      await fs.writeFile(filePath, JSON.stringify(newDoc, null, 2) + "\n", "utf8");
      await setActiveAppId(newDoc.bundle_id);
      try { await regenPricing({ pricingPath: filePath }); }
      catch (e) { return sendJson(res, 500, { error: "regen failed", details: e.message }); }
      const after = JSON.parse(await fs.readFile(filePath, "utf8"));
      return sendJson(res, 200, after);
    }

    // --- GET history ---
    if (req.method === "GET" && url.pathname === "/api/history") {
      const snapshots = [];
      try {
        const entries = await fs.readdir(HISTORY_DIR, { withFileTypes: true });
        for (const e of entries) {
          if (!e.isFile() || !e.name.endsWith(".json")) continue;
          const filePath = path.join(HISTORY_DIR, e.name);
          const stat = await fs.stat(filePath);
          try {
            const data = JSON.parse(await fs.readFile(filePath, "utf8"));
            snapshots.push({
              filename: e.name,
              timestamp: stat.mtime.toISOString(),
              bundle_id: data.bundle_id,
              product_count: (data.products || []).length,
            });
          } catch { /* skip */ }
        }
      } catch { /* history may not exist */ }
      snapshots.sort((a, b) => b.timestamp.localeCompare(a.timestamp));
      return sendJson(res, 200, snapshots);
    }

    // --- POST history/restore ---
    // Snapshot files are named <bundle>__<ts>.json. Restore reads the snapshot's
    // own bundle_id and writes to apps/<bundle>/pricing.json — switches .current-app too.
    if (req.method === "POST" && url.pathname === "/api/history/restore") {
      const { filename } = await readJson(req).catch(() => ({}));
      if (!filename || !/^[a-zA-Z0-9._-]+\.json$/.test(filename)) {
        return sendJson(res, 400, { error: "invalid filename" });
      }
      const src = path.join(HISTORY_DIR, filename);
      try { await fs.access(src); }
      catch { return sendJson(res, 404, { error: "snapshot not found" }); }
      await snapshotHistory();
      const data = await fs.readFile(src, "utf8");
      const doc = JSON.parse(data);
      const targetBundle = doc.bundle_id;
      if (!targetBundle) return sendJson(res, 400, { error: "snapshot has no bundle_id" });
      const target = appPricingPath(targetBundle);
      await fs.mkdir(path.dirname(target), { recursive: true });
      await fs.writeFile(target, data, "utf8");
      await setActiveAppId(targetBundle);
      return sendJson(res, 200, doc);
    }

    // --- POST screenshot ---
    if (req.method === "POST" && url.pathname === "/api/screenshot") {
      const buf = await readRaw(req);
      const ct = req.headers["content-type"] || "";
      const file = parseMultipart(buf, ct);
      if (!file) {
        return sendJson(res, 400, { error: "could not parse upload (expected multipart/form-data with 'file')" });
      }
      // Validate: must be PNG or JPEG, size reasonable
      const ext = path.extname(file.filename).toLowerCase();
      if (![".png", ".jpg", ".jpeg"].includes(ext)) {
        return sendJson(res, 400, { error: "only .png/.jpg/.jpeg accepted" });
      }
      if (file.data.length > 5 * 1024 * 1024) {
        return sendJson(res, 400, { error: "file too large (>5MB)" });
      }
      // Save to appicon/ with original filename (sanitised)
      const safeName = file.filename.replace(/[^a-zA-Z0-9._-]/g, "_");
      const dest = path.join(APPICON, safeName);
      await fs.mkdir(APPICON, { recursive: true });
      await fs.writeFile(dest, file.data);
      const relPath = path.relative(ROOT, dest);
      return sendJson(res, 200, { path: relPath });
    }

    // --- GET asc-apps: list apps from App Store Connect API ---
    if (req.method === "GET" && url.pathname === "/api/asc-apps") {
      try {
        const r = await ascGetAll("/v1/apps", { limit: 200 });
        const apps = r.data.map(d => ({
          app_id: d.id,
          bundle_id: d.attributes?.bundleId || "",
          name: d.attributes?.name || "",
          primary_locale: d.attributes?.primaryLocale || "",
          sku: d.attributes?.sku || "",
        }));
        return sendJson(res, 200, { ok: true, apps });
      } catch (e) {
        return sendJson(res, 200, { ok: false, error: e.message });
      }
    }

    // --- POST pull-asc: read-only pull of products/groups/app-info from App Store Connect ---
    // Body: { app_id?: string, dry_run?: boolean }
    //   - With an active app: pull into it (app_id defaults to active.app_id).
    //   - Without an active app: app_id is required; the endpoint creates a new
    //     apps/<bundle>/pricing.json based on the ASC `bundleId` lookup.
    if (req.method === "POST" && url.pathname === "/api/pull-asc") {
      const body = await readJson(req).catch(() => ({}));
      const activeId = await readActiveAppId();
      let current;
      let isCreating = false;
      if (activeId) {
        current = JSON.parse(await fs.readFile(appPricingPath(activeId), "utf8"));
      } else {
        if (!body.app_id) return sendJson(res, 400, { error: "no active app and no app_id provided" });
        try {
          const meta = await ascGet(`/v1/apps/${body.app_id}`);
          const attrs = meta?.data?.attributes || {};
          current = buildAppTemplate({
            bundle_id: attrs.bundleId || `_draft_asc_${body.app_id}`,
            app_id: String(body.app_id),
            name: attrs.name || "",
            base_locale: attrs.primaryLocale || "en-US",
          });
          isCreating = true;
        } catch (e) {
          return sendJson(res, 200, { ok: false, error: `ASC apps view failed: ${e.message}` });
        }
      }
      const appId = body.app_id || current.app_id;
      if (!appId) return sendJson(res, 400, { error: "no app_id in body or active pricing.json" });

      let asc;
      try { asc = await pullFromAsc(appId); }
      catch (e) {
        return sendJson(res, 200, { ok: false, error: `ASC API failed: ${e.message}` });
      }

      const merged = await mergeAscIntoDoc(current, asc);
      const diff = diffDocs(current, merged);

      if (body.dry_run) {
        return sendJson(res, 200, { ok: true, diff, asc_summary: {
          products: asc.products.length,
          groups: asc.subscription_groups.length,
          has_app_info: !!asc.app_info,
          will_create_app: isCreating,
          target_bundle: merged.bundle_id,
        }});
      }

      // Snapshot prior state — only meaningful when there's an active app already.
      if (!isCreating) await snapshotHistory();

      const targetBundle = merged.bundle_id;
      if (!targetBundle) return sendJson(res, 400, { error: "merged doc has no bundle_id" });
      const writePath = appPricingPath(targetBundle);
      // If creating, refuse to clobber an existing app dir — user should switch first.
      if (isCreating) {
        try { await fs.access(writePath); return sendJson(res, 409, { error: `apps/${targetBundle}/ already exists — switch to it first` }); }
        catch {}
      }
      await fs.mkdir(path.dirname(writePath), { recursive: true });
      await fs.writeFile(writePath, JSON.stringify(merged, null, 2) + "\n", "utf8");
      await setActiveAppId(targetBundle);

      try { await regenPricing({ pricingPath: writePath }); }
      catch (e) {
        return sendJson(res, 200, {
          ok: false,
          error: `pulled successfully but regen failed`,
          stderr: e.message,
        });
      }
      const finalDoc = JSON.parse(await fs.readFile(writePath, "utf8"));
      return sendJson(res, 200, { ok: true, diff, doc: finalDoc });
    }

    if (req.method === "POST" && url.pathname === "/api/push/plan") {
      // Dry-run: spawn push_asc.mjs --plan-only, capture stdout JSON, return it.
      // No writes happen on Apple side.
      let stdout = "", stderr = "";
      const child = spawn(process.execPath, [PUSH, "--plan-only"], { cwd: ROOT, env: process.env });
      child.stdout.on("data", d => { stdout += d.toString("utf8"); });
      child.stderr.on("data", d => { stderr += d.toString("utf8"); });
      child.on("close", (code) => {
        if (code !== 0) return sendJson(res, 500, { ok: false, error: `plan exited ${code}`, stderr });
        try {
          const parsed = JSON.parse(stdout.trim().split("\n").pop() || "{}");
          return sendJson(res, 200, { ok: true, ...parsed });
        } catch (e) {
          return sendJson(res, 500, { ok: false, error: `plan output not JSON: ${e.message}`, stdout: stdout.slice(-500), stderr });
        }
      });
      child.on("error", (e) => sendJson(res, 500, { ok: false, error: e.message }));
      return;
    }

    if (req.method === "POST" && url.pathname === "/api/push") {
      // Stream push_asc.mjs output to the client live (chunked text/plain) so the
      // log panel fills as territories are processed instead of staying empty for
      // 30-60s. The exit code is written on the final line as `__EXIT__:N` which
      // the client parses out before display.
      //
      // Optional JSON body: { skip: ["pricing", "promo-offers", ...] } — categories
      // to exclude. We forward as PUSH_SKIP env var so push_asc.mjs can act on it.
      let skipCats = [];
      try {
        const raw = await new Promise(r => {
          let buf = ""; req.on("data", c => buf += c); req.on("end", () => r(buf));
        });
        if (raw.trim()) {
          const body = JSON.parse(raw);
          if (Array.isArray(body.skip)) skipCats = body.skip.filter(s => typeof s === "string");
        }
      } catch { /* no body or invalid — proceed without skipping */ }
      res.writeHead(200, {
        "Content-Type": "text/plain; charset=utf-8",
        "Cache-Control": "no-store",
        "X-Accel-Buffering": "no",
      });
      const env = { ...process.env };
      if (skipCats.length) env.PUSH_SKIP = skipCats.join(",");
      const child = spawn(process.execPath, [PUSH], { cwd: ROOT, env });
      const writeChunk = (d) => res.write(stripAnsi(d.toString("utf8")));
      child.stdout.on("data", writeChunk);
      child.stderr.on("data", writeChunk);
      const timer = setTimeout(() => {
        child.kill("SIGKILL");
        res.write("\n__EXIT__:-1\n");
        res.end();
      }, 10 * 60_000);
      child.on("close", (code) => {
        clearTimeout(timer);
        res.write(`\n__EXIT__:${code}\n`);
        res.end();
      });
      child.on("error", (e) => {
        clearTimeout(timer);
        res.write(`\nspawn error: ${e.message}\n__EXIT__:-1\n`);
        res.end();
      });
      return;
    }

    res.writeHead(404);
    res.end();
  } catch (e) {
    sendJson(res, 500, { error: e.message });
  }
});

async function preflight() {
  for (const [name, p] of [["pricing_ui.html", HTML], ["push_asc.mjs", PUSH]]) {
    try { await fs.access(p); }
    catch { console.error(`${name} not found at ${p}`); process.exit(1); }
  }
  await fs.mkdir(PRESETS_DIR, { recursive: true });
  await reloadDefaultsFromPreset();
  await fs.mkdir(APPS_DIR, { recursive: true });
  const activeId = await readActiveAppId();
  if (activeId) {
    try { await fs.access(appPricingPath(activeId)); }
    catch { console.warn(`active app ${activeId} has no pricing.json at ${appPricingPath(activeId)} — create or pull one via the UI`); }
  } else {
    console.warn("no apps/<bundle>/pricing.json found — create one via the UI wizard");
  }
}

(async () => {
  await preflight();
  server.listen(PORT, "127.0.0.1", () => {
    const url = `http://127.0.0.1:${PORT}/`;
    console.log(`Pricing UI: ${url}`);
    setTimeout(() => {
      const opener = process.platform === "darwin" ? "open"
                    : process.platform === "win32" ? "start" : "xdg-open";
      spawn(opener, [url], { detached: true, stdio: "ignore" }).unref();
    }, 300);
  });
  process.on("SIGINT", () => { console.log("\nShutting down."); server.close(() => process.exit(0)); });
})();
