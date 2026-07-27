import { afterEach, describe, expect, it } from "vitest";
import { collection, installAscMock, resource, route, type AscHandler, type AscMock } from "@/test/asc-mock";
import { findPricePoint, setSubscriptionPrices } from "./pricing-writes";

/**
 * Price writes.
 *
 * Resolving a price point costs a paginated request per territory, so a push
 * that changes nothing must make one read and stop.
 */

const SUB = "42";

let mock: AscMock | null = null;

afterEach(() => {
  mock?.restore();
  mock = null;
});

function install(handlers: AscHandler[]): AscMock {
  mock = installAscMock(handlers);
  return mock;
}

/**
 * Apple identifies a subscription price by a base64 JSON composite; slot 0 is
 * the price that applies to new subscribers, and the others must be ignored.
 */
function priceId(territory: string, slot = 0): string {
  return Buffer.from(JSON.stringify({ a: SUB, c: territory, p: slot })).toString("base64");
}

function currentPrices(byTerritory: Record<string, number>, slot = 0) {
  const data = Object.keys(byTerritory).map((territory) => ({
    id: priceId(territory, slot),
    type: "subscriptionPrices",
    relationships: {
      territory: { data: { id: territory, type: "territories" } },
      subscriptionPricePoint: { data: { id: `pp-${territory}`, type: "subscriptionPricePoints" } },
    },
  }));
  const included = Object.entries(byTerritory).map(([territory, amount]) => ({
    id: `pp-${territory}`,
    type: "subscriptionPricePoints",
    attributes: { customerPrice: String(amount) },
  }));
  return collection(data, included);
}

describe("setSubscriptionPrices", () => {
  it("writes nothing when every territory already holds the target price", async () => {
    const api = install([
      route("GET", "/subscriptions/42/prices", currentPrices({ USA: 39.99, AUT: 35.99 })),
    ]);

    const result = await setSubscriptionPrices(
      SUB,
      new Map([["USA", 39.99], ["AUT", 35.99]]),
    );

    expect(result).toMatchObject({ written: 0, unchanged: 2 });
    expect(api.calls).toHaveLength(1);
  });

  it("only resolves price points for territories that changed", async () => {
    const api = install([
      route("GET", "/subscriptions/42/prices", currentPrices({ USA: 39.99, AUT: 35.99 })),
      route("GET", "/pricePoints", collection([
        { id: "pp-new", type: "subscriptionPricePoints", attributes: { customerPrice: "29.99" } },
      ])),
      route("POST", "/v1/subscriptionPrices", resource({ id: "new", type: "subscriptionPrices" })),
    ]);

    const result = await setSubscriptionPrices(
      SUB,
      new Map([["USA", 39.99], ["AUT", 29.99]]),
    );

    expect(result).toMatchObject({ written: 1, unchanged: 1 });
    const lookups = api.matching("GET", "/pricePoints");
    expect(lookups).toHaveLength(1);
    expect(new URL(lookups[0]!.url).searchParams.get("filter[territory]")).toBe("AUT");
  });

  it("ignores scheduled prices in other slots", async () => {
    const api = install([
      // Slot 1 is a future price; it must not be read as the current one.
      route("GET", "/subscriptions/42/prices", currentPrices({ USA: 19.99 }, 1)),
      route("GET", "/pricePoints", collection([
        { id: "pp-new", type: "subscriptionPricePoints", attributes: { customerPrice: "39.99" } },
      ])),
      route("POST", "/v1/subscriptionPrices", resource({ id: "new", type: "subscriptionPrices" })),
    ]);

    const result = await setSubscriptionPrices(SUB, new Map([["USA", 39.99]]));
    expect(result.written).toBe(1);
    expect(api.matching("POST", "/v1/subscriptionPrices")).toHaveLength(1);
  });

  it("names the territory when no price point can be resolved", async () => {
    install([
      route("GET", "/subscriptions/42/prices", collection([])),
      route("GET", "/pricePoints", collection([])),
    ]);

    const result = await setSubscriptionPrices(SUB, new Map([["USA", 39.99]]));
    expect(result.written).toBe(0);
    expect(result.failures.map((f) => f.territory)).toEqual(["USA"]);
  });
});

describe("findPricePoint", () => {
  it("picks the candidate closest to the target", async () => {
    install([
      route("GET", "/pricePoints", collection([
        { id: "a", type: "subscriptionPricePoints", attributes: { customerPrice: "29.99" } },
        { id: "b", type: "subscriptionPricePoints", attributes: { customerPrice: "39.99" } },
        { id: "c", type: "subscriptionPricePoints", attributes: { customerPrice: "49.99" } },
      ])),
    ]);

    expect(await findPricePoint("/v1/subscriptions/42/pricePoints", "USA", 41)).toMatchObject({
      id: "b",
    });
  });

  it("returns null when the currency has no ladder", async () => {
    install([route("GET", "/pricePoints", collection([]))]);
    expect(await findPricePoint("/v1/subscriptions/42/pricePoints", "USA", 39.99)).toBeNull();
  });
});
