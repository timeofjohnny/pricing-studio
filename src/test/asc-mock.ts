import { vi } from "vitest";

/**
 * A stand-in for App Store Connect.
 *
 * The client talks to Apple through the global `fetch`, so replacing that is
 * enough to exercise the real request building, retry handling, JSON:API paging
 * and error mapping — the parts most likely to be wrong — without a network.
 *
 * Handlers are consulted in order and the first one to return a reply wins,
 * which lets a test override one endpoint and leave the rest to a shared set of
 * defaults. Every request is recorded in `calls`, in order, because several of
 * the behaviours worth testing are about sequence: that a screenshot is uploaded
 * before the old one is deleted, or that an unchanged offer is never PATCHed.
 */

export interface AscCall {
  readonly method: string;
  /** Path without the host, e.g. `/v1/subscriptions/42/introductoryOffers`. */
  readonly path: string;
  readonly url: string;
  readonly body: unknown;
}

export interface AscReply {
  readonly status?: number;
  readonly body?: unknown;
}

export type AscHandler = (call: AscCall) => AscReply | undefined;

export interface AscMock {
  readonly calls: AscCall[];
  /** Calls matching a method and a path fragment, in order. */
  matching(method: string, fragment: string | RegExp): AscCall[];
  restore(): void;
}

/** A JSON:API collection response. */
export function collection(
  data: Array<Record<string, unknown>>,
  included: Array<Record<string, unknown>> = [],
): AscReply {
  return { body: { data, included } };
}

/** A JSON:API single-resource response. */
export function resource(data: Record<string, unknown>): AscReply {
  return { body: { data } };
}

export function installAscMock(handlers: AscHandler[]): AscMock {
  const calls: AscCall[] = [];
  const original = globalThis.fetch;

  const fake = vi.fn(async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const url = input instanceof URL ? input.toString() : typeof input === "string" ? input : input.url;
    const method = init?.method ?? "GET";
    const rawBody = init?.body;
    let body: unknown = null;
    if (typeof rawBody === "string") {
      try {
        body = JSON.parse(rawBody);
      } catch {
        body = rawBody;
      }
    } else if (rawBody) {
      body = rawBody;
    }

    const call: AscCall = { method, url, path: new URL(url).pathname, body };
    calls.push(call);

    for (const handler of handlers) {
      const reply = handler(call);
      if (!reply) continue;
      const status = reply.status ?? 200;
      if (status === 204 || reply.body === undefined) {
        return new Response(null, { status });
      }
      return new Response(JSON.stringify(reply.body), {
        status,
        headers: { "Content-Type": "application/json" },
      });
    }

    // An unhandled endpoint is a test bug, not an Apple error: fail loudly
    // rather than let the code under test see a plausible-looking 404.
    throw new Error(`No mock handler for ${method} ${call.path}`);
  });

  globalThis.fetch = fake as unknown as typeof fetch;

  return {
    calls,
    matching(method, fragment) {
      return calls.filter(
        (call) =>
          call.method === method &&
          (typeof fragment === "string" ? call.path.includes(fragment) : fragment.test(call.path)),
      );
    },
    restore() {
      globalThis.fetch = original;
    },
  };
}

/** Matches a method and a path fragment, replying with a fixed body. */
export function route(
  method: string,
  fragment: string | RegExp,
  reply: AscReply | ((call: AscCall) => AscReply),
): AscHandler {
  return (call) => {
    if (call.method !== method) return undefined;
    const hit =
      typeof fragment === "string" ? call.path.includes(fragment) : fragment.test(call.path);
    if (!hit) return undefined;
    return typeof reply === "function" ? reply(call) : reply;
  };
}
