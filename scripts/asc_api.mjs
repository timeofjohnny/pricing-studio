// Direct App Store Connect REST API client.
//
// Credentials are read from ASC_KEY_ID / ASC_ISSUER_ID / ASC_PRIVATE_KEY_PEM env vars.
// On startup we also auto-load the project's .env file (no npm dep — tiny parser below)
// so that running `node scripts/pricing_ui.mjs` from the repo just works.

import fs from "node:fs/promises";
import { readFileSync, existsSync } from "node:fs";
import crypto from "node:crypto";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
const ENV_FILE = path.join(ROOT, ".env");

// Minimal .env parser — supports KEY=value, # comments, blank lines.
// Values that start with " or ' are JSON-parsed so embedded \n, \", etc. work.
function loadDotenv() {
  if (!existsSync(ENV_FILE)) return;
  const text = readFileSync(ENV_FILE, "utf8");
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const eq = line.indexOf("=");
    if (eq < 0) continue;
    const key = line.slice(0, eq).trim();
    let value = line.slice(eq + 1).trim();
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      try { value = JSON.parse(value.replace(/^'(.*)'$/, '"$1"')); } catch {}
    }
    if (!(key in process.env)) process.env[key] = value; // existing env wins
  }
}
loadDotenv();

const API_BASE = "https://api.appstoreconnect.apple.com";
const JWT_TTL_SECONDS = 20 * 60; // Apple max is 20 min

let _creds = null;
let _jwt = null;
let _jwtExpiresAt = 0;

async function loadCreds() {
  if (_creds) return _creds;
  const { ASC_KEY_ID, ASC_ISSUER_ID, ASC_PRIVATE_KEY_PEM } = process.env;
  if (!ASC_KEY_ID || !ASC_ISSUER_ID || !ASC_PRIVATE_KEY_PEM) {
    throw new Error("ASC credentials missing — set ASC_KEY_ID, ASC_ISSUER_ID, ASC_PRIVATE_KEY_PEM (in .env or shell env)");
  }
  _creds = {
    keyID: ASC_KEY_ID,
    issuerID: ASC_ISSUER_ID,
    privateKeyPEM: ASC_PRIVATE_KEY_PEM.replace(/\\n/g, "\n"),
  };
  return _creds;
}

// Build a signed ES256 JWT for the App Store Connect API.
// Apple expects header.payload.signature with the signature in JOSE (r||s) form,
// not the DER form node-crypto emits by default.
async function signJwt() {
  const now = Math.floor(Date.now() / 1000);
  if (_jwt && now < _jwtExpiresAt - 30) return _jwt;
  const creds = await loadCreds();
  const exp = now + JWT_TTL_SECONDS;
  const header = { alg: "ES256", kid: creds.keyID, typ: "JWT" };
  const payload = { iss: creds.issuerID, iat: now, exp, aud: "appstoreconnect-v1" };
  const b64url = (obj) => Buffer.from(JSON.stringify(obj)).toString("base64url");
  const signingInput = `${b64url(header)}.${b64url(payload)}`;
  const keyObj = crypto.createPrivateKey(creds.privateKeyPEM);
  const signatureJose = crypto.sign("sha256", Buffer.from(signingInput), {
    key: keyObj,
    dsaEncoding: "ieee-p1363", // r||s concat — what JOSE expects
  });
  _jwt = `${signingInput}.${signatureJose.toString("base64url")}`;
  _jwtExpiresAt = exp;
  return _jwt;
}

function buildUrl(pathOrUrl, params) {
  const url = pathOrUrl.startsWith("http") ? new URL(pathOrUrl) : new URL(API_BASE + pathOrUrl);
  if (params) {
    for (const [k, v] of Object.entries(params)) {
      if (v == null) continue;
      url.searchParams.set(k, String(v));
    }
  }
  return url;
}

async function request(method, pathOrUrl, { params, body, retries = 4 } = {}) {
  const token = await signJwt();
  const url = buildUrl(pathOrUrl, params);
  const debug = process.env.DEBUG_ASC === "1";
  for (let attempt = 0; attempt <= retries; attempt++) {
    // Per-request timeout: Apple sometimes hangs on a single socket — without this
    // the parent push can stall indefinitely.
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 30_000);
    let res;
    const t0 = Date.now();
    try {
      if (debug) console.error(`[asc] ${method} ${url.pathname}${url.search} attempt=${attempt + 1}/${retries + 1}`);
      res = await fetch(url, {
        method,
        headers: {
          Authorization: `Bearer ${token}`,
          Accept: "application/json",
          ...(body ? { "Content-Type": "application/json" } : {}),
        },
        body: body ? JSON.stringify(body) : undefined,
        signal: ctrl.signal,
      });
    } catch (e) {
      clearTimeout(timer);
      if (e.name === "AbortError" && attempt < retries) {
        await new Promise(r => setTimeout(r, 1000 * Math.pow(2, attempt)));
        continue;
      }
      throw new Error(`ASC ${method} ${url.pathname} timed out after 30s`);
    }
    clearTimeout(timer);
    if (debug) console.error(`[asc]   ← ${res.status} in ${Date.now() - t0}ms`);
    // 429 (rate-limit) and 5xx are retryable
    if ((res.status === 429 || res.status >= 500) && attempt < retries) {
      // Exponential backoff with jitter — 429 rate-limits respond best to several
      // seconds of pause. Sequence: 1s, 2s, 4s, 8s (+ up to 500ms jitter).
      const backoff = 1000 * Math.pow(2, attempt) + Math.random() * 500;
      if (debug) console.error(`[asc]   retry in ${Math.round(backoff)}ms (status ${res.status})`);
      await new Promise(r => setTimeout(r, backoff));
      continue;
    }
    if (res.status === 204) return null;
    const text = await res.text();
    let parsed = null;
    try { parsed = text ? JSON.parse(text) : null; } catch {}
    if (!res.ok) {
      const apiErrors = parsed?.errors?.map(e => `${e.title || e.code}: ${e.detail}`).join("; ") || text.slice(0, 500);
      const err = new Error(`ASC ${method} ${url.pathname} → ${res.status}: ${apiErrors}`);
      err.status = res.status;
      err.body = parsed;
      throw err;
    }
    return parsed;
  }
}

export async function ascGet(p, params) { return request("GET", p, { params }); }
export async function ascPost(p, body) { return request("POST", p, { body }); }
export async function ascPatch(p, body) { return request("PATCH", p, { body }); }
export async function ascDelete(p) { return request("DELETE", p); }

// Paginated GET — follows `links.next` until exhausted, merging `data` and `included`.
export async function ascGetAll(p, params) {
  const out = { data: [], included: [], meta: null };
  let firstUrl = buildUrl(p, params).toString();
  let nextUrl = firstUrl;
  while (nextUrl) {
    const resp = await request("GET", nextUrl);
    if (Array.isArray(resp?.data)) out.data.push(...resp.data);
    if (Array.isArray(resp?.included)) out.included.push(...resp.included);
    if (resp?.meta) out.meta = resp.meta;
    nextUrl = resp?.links?.next || null;
  }
  return out;
}

// Decode ASC price-point / subscription-price IDs (base64-encoded JSON).
// Subscription price IDs:    { a: subscription_id, c: territory_iso2, d, p: slot }
// Subscription pricePoint IDs:{ s: subscription_id, t: territory_iso3, p: tier }
export function decodeAscId(id) {
  try {
    const pad = "=".repeat((4 - (id.length % 4)) % 4);
    return JSON.parse(Buffer.from(id + pad, "base64").toString("utf8"));
  } catch { return null; }
}

export function encodeAscId(payload) {
  return Buffer.from(JSON.stringify(payload)).toString("base64url");
}
