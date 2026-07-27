import crypto from "node:crypto";
import { loadCredentials } from "./credentials";

/**
 * Minimal App Store Connect REST client.
 *
 * Server-side only — it signs JWTs with the private key and must never be
 * bundled into client code.
 */

const API_BASE = "https://api.appstoreconnect.apple.com";
/** Apple rejects tokens with a lifetime over 20 minutes. */
const JWT_TTL_SECONDS = 20 * 60;
const REQUEST_TIMEOUT_MS = 30_000;
const MAX_RETRIES = 4;

export interface JsonApiResource<A = Record<string, unknown>> {
  id: string;
  type: string;
  attributes?: A;
  relationships?: Record<string, { data?: { id: string; type: string } | Array<{ id: string; type: string }> | null; meta?: { paging?: { total?: number } } }>;
}

export interface JsonApiResponse<A = Record<string, unknown>> {
  data?: JsonApiResource<A> | JsonApiResource<A>[];
  included?: JsonApiResource[];
  links?: { next?: string };
  meta?: { paging?: { total?: number } };
}

export interface JsonApiCollection<A = Record<string, unknown>> {
  data: JsonApiResource<A>[];
  included: JsonApiResource[];
  meta: { paging?: { total?: number } } | null;
}

export class AscApiError extends Error {
  readonly status: number;
  readonly detail: string;

  constructor(method: string, path: string, status: number, detail: string) {
    super(`App Store Connect ${method} ${path} → ${status}: ${detail}`);
    this.name = "AscApiError";
    this.status = status;
    this.detail = detail;
  }
}

interface AppleErrorBody {
  errors?: Array<{ title?: string; code?: string; detail?: string }>;
}

let token: { value: string; expiresAt: number } | null = null;

function signToken(): string {
  const now = Math.floor(Date.now() / 1000);
  if (token && now < token.expiresAt - 30) return token.value;

  const credentials = loadCredentials();
  const expiresAt = now + JWT_TTL_SECONDS;
  const encode = (obj: unknown) => Buffer.from(JSON.stringify(obj)).toString("base64url");
  const header = { alg: "ES256", kid: credentials.keyId, typ: "JWT" };
  const payload = {
    iss: credentials.issuerId,
    iat: now,
    exp: expiresAt,
    aud: "appstoreconnect-v1",
  };
  const signingInput = `${encode(header)}.${encode(payload)}`;
  const signature = crypto.sign("sha256", Buffer.from(signingInput), {
    key: crypto.createPrivateKey(credentials.privateKeyPem),
    // Apple expects JOSE r||s, not the DER encoding Node emits by default.
    dsaEncoding: "ieee-p1363",
  });

  token = { value: `${signingInput}.${signature.toString("base64url")}`, expiresAt };
  return token.value;
}

function buildUrl(pathOrUrl: string, params?: Record<string, string | number | undefined>): URL {
  const url = pathOrUrl.startsWith("http") ? new URL(pathOrUrl) : new URL(API_BASE + pathOrUrl);
  for (const [key, value] of Object.entries(params ?? {})) {
    if (value === undefined) continue;
    url.searchParams.set(key, String(value));
  }
  return url;
}

async function request<T = JsonApiResponse>(
  method: "GET" | "POST" | "PATCH" | "DELETE",
  pathOrUrl: string,
  options: { params?: Record<string, string | number | undefined>; body?: unknown } = {},
): Promise<T | null> {
  const url = buildUrl(pathOrUrl, options.params);

  for (let attempt = 0; attempt <= MAX_RETRIES; attempt++) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
    let response: Response;
    try {
      response = await fetch(url, {
        method,
        headers: {
          Authorization: `Bearer ${signToken()}`,
          Accept: "application/json",
          ...(options.body ? { "Content-Type": "application/json" } : {}),
        },
        body: options.body ? JSON.stringify(options.body) : undefined,
        signal: controller.signal,
      });
    } catch (error) {
      clearTimeout(timer);
      // Apple occasionally leaves a socket hanging; retry rather than fail the
      // whole push over one stalled territory.
      const aborted = error instanceof Error && error.name === "AbortError";
      if (aborted && attempt < MAX_RETRIES) {
        await sleep(backoffMs(attempt));
        continue;
      }
      throw new AscApiError(method, url.pathname, 0, aborted ? "timed out after 30s" : String(error));
    } finally {
      clearTimeout(timer);
    }

    if ((response.status === 429 || response.status >= 500) && attempt < MAX_RETRIES) {
      await sleep(backoffMs(attempt));
      continue;
    }

    if (response.status === 204) return null;

    const text = await response.text();
    let parsed: unknown = null;
    try {
      parsed = text ? JSON.parse(text) : null;
    } catch {
      /* Apple returned a non-JSON body; fall through with the raw text. */
    }

    if (!response.ok) {
      const body = parsed as AppleErrorBody | null;
      const detail =
        body?.errors?.map((e) => `${e.title ?? e.code}: ${e.detail}`).join("; ") || text.slice(0, 500);
      throw new AscApiError(method, url.pathname, response.status, detail);
    }

    return parsed as T;
  }

  throw new AscApiError(method, url.pathname, 0, "retries exhausted");
}

/** Exponential backoff with jitter: 1s, 2s, 4s, 8s. */
function backoffMs(attempt: number): number {
  return 1000 * 2 ** attempt + Math.random() * 500;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function ascGet<A = Record<string, unknown>>(
  path: string,
  params?: Record<string, string | number | undefined>,
): Promise<JsonApiResponse<A> | null> {
  return request<JsonApiResponse<A>>("GET", path, { params });
}

export function ascPost<A = Record<string, unknown>>(
  path: string,
  body: unknown,
): Promise<JsonApiResponse<A> | null> {
  return request<JsonApiResponse<A>>("POST", path, { body });
}

export function ascPatch<A = Record<string, unknown>>(
  path: string,
  body: unknown,
): Promise<JsonApiResponse<A> | null> {
  return request<JsonApiResponse<A>>("PATCH", path, { body });
}

/**
 * DELETE optionally takes a body: bulk relationship endpoints (for example
 * `/v1/subscriptions/{id}/relationships/introductoryOffers`) expect an array of
 * resource linkages to remove.
 */
export function ascDelete(path: string, body?: unknown): Promise<JsonApiResponse | null> {
  return request("DELETE", path, { body });
}

/** Follow `links.next` until the collection is exhausted. */
export async function ascGetAll<A = Record<string, unknown>>(
  path: string,
  params?: Record<string, string | number | undefined>,
): Promise<JsonApiCollection<A>> {
  const out: JsonApiCollection<A> = { data: [], included: [], meta: null };
  let next: string | null = buildUrl(path, params).toString();

  while (next) {
    const page: JsonApiResponse<A> | null = await request<JsonApiResponse<A>>("GET", next);
    if (Array.isArray(page?.data)) out.data.push(...page.data);
    if (Array.isArray(page?.included)) out.included.push(...page.included);
    if (page?.meta) out.meta = page.meta;
    next = page?.links?.next ?? null;
  }
  return out;
}

/**
 * Apple encodes composite identifiers as base64 JSON. Subscription price ids
 * decode to `{ a: subscriptionId, c: territory, p: slot }`, where slot 0 is the
 * price active for new subscribers.
 */
export function decodeAscId(id: string): Record<string, unknown> | null {
  try {
    const padding = "=".repeat((4 - (id.length % 4)) % 4);
    return JSON.parse(Buffer.from(id + padding, "base64").toString("utf8"));
  } catch {
    return null;
  }
}

export function relationshipId(
  resource: JsonApiResource | undefined,
  name: string,
): string | undefined {
  const data = resource?.relationships?.[name]?.data;
  if (!data || Array.isArray(data)) return undefined;
  return data.id;
}

export function relationshipTotal(
  resource: JsonApiResource | undefined,
  name: string,
): number | undefined {
  return resource?.relationships?.[name]?.meta?.paging?.total;
}
