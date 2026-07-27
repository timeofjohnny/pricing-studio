import { afterEach, describe, expect, it } from "vitest";
import type { IntroOffer, PromotionalOffer } from "@/core/domain/schema";
import { collection, installAscMock, resource, route, type AscHandler, type AscMock } from "@/test/asc-mock";
import { ImmutablePromoError, syncIntroOffers, syncPromotionalOffers } from "./offers";

/**
 * Offer reconciliation against a stand-in App Store Connect.
 *
 * Every case here is destructive if it goes wrong: Apple has no PATCH for an
 * introductory offer, so a change is delete-then-create, and a deleted
 * promotional offer can never be recreated under the same code.
 */

let mock: AscMock | null = null;

afterEach(() => {
  mock?.restore();
  mock = null;
});

const SUB = "42";

/** An upstream introductory offer record. */
function introRecord(input: {
  id: string;
  territory: string;
  mode?: string;
  duration?: string;
  periods?: number;
  endDate?: string | null;
  pricePointId?: string;
}) {
  return {
    id: input.id,
    type: "subscriptionIntroductoryOffers",
    attributes: {
      offerMode: input.mode ?? "FREE_TRIAL",
      duration: input.duration ?? "THREE_DAYS",
      numberOfPeriods: input.periods ?? 1,
      endDate: input.endDate ?? null,
    },
    relationships: {
      territory: { data: { id: input.territory, type: "territories" } },
      ...(input.pricePointId
        ? { subscriptionPricePoint: { data: { id: input.pricePointId, type: "subscriptionPricePoints" } } }
        : {}),
    },
  };
}

const FREE_TRIAL: IntroOffer = { mode: "FREE_TRIAL", duration: "THREE_DAYS", periods: 1 };

function install(handlers: AscHandler[]): AscMock {
  mock = installAscMock(handlers);
  return mock;
}

describe("syncIntroOffers", () => {
  it("leaves a territory alone when both sides have nothing", async () => {
    install([route("GET", "/introductoryOffers", collection([]))]);
    const result = await syncIntroOffers(SUB, new Map([["USA", null]]));
    expect(result).toMatchObject({ created: 0, deleted: 0, unchanged: 0, skipped: 0 });
  });

  it("deletes an always-on offer the document no longer wants", async () => {
    const api = install([
      route("GET", "/introductoryOffers", collection([introRecord({ id: "o1", territory: "USA" })])),
      route("DELETE", "/subscriptionIntroductoryOffers/o1", { status: 204 }),
    ]);

    const result = await syncIntroOffers(SUB, new Map([["USA", null]]));
    expect(result.deleted).toBe(1);
    expect(api.matching("DELETE", "/subscriptionIntroductoryOffers/o1")).toHaveLength(1);
  });

  /**
   * The pull drops time-limited offers because the document cannot express one.
   * "The document has no offer here" is therefore not evidence that Apple should
   * have none either — deleting it would destroy a campaign the studio cannot
   * even describe, and the push plan would show nothing for it.
   */
  it("never deletes a time-limited offer the document cannot model", async () => {
    const api = install([
      route(
        "GET",
        "/introductoryOffers",
        collection([introRecord({ id: "o1", territory: "USA", endDate: "2026-12-31" })]),
      ),
    ]);

    const result = await syncIntroOffers(SUB, new Map([["USA", null]]));

    expect(result.skipped).toBe(1);
    expect(result.deleted).toBe(0);
    expect(api.matching("DELETE", "/subscriptionIntroductoryOffers")).toHaveLength(0);
    expect(result.notes.join(" ")).toMatch(/time-limited/);
  });

  it("counts an unchanged offer without touching Apple", async () => {
    const api = install([
      route("GET", "/introductoryOffers", collection([introRecord({ id: "o1", territory: "USA" })])),
    ]);

    const result = await syncIntroOffers(SUB, new Map([["USA", FREE_TRIAL]]));

    expect(result).toMatchObject({ unchanged: 1, created: 0, deleted: 0 });
    expect(api.matching("POST", "/subscriptionIntroductoryOffers")).toHaveLength(0);
    expect(api.matching("DELETE", "/subscriptionIntroductoryOffers")).toHaveLength(0);
  });

  it("replaces an offer whose duration changed, delete before create", async () => {
    const api = install([
      route(
        "GET",
        "/introductoryOffers",
        collection([introRecord({ id: "o1", territory: "USA", duration: "ONE_WEEK" })]),
      ),
      route("DELETE", "/subscriptionIntroductoryOffers/o1", { status: 204 }),
      route("POST", "/subscriptionIntroductoryOffers", resource({ id: "o2", type: "subscriptionIntroductoryOffers" })),
    ]);

    const result = await syncIntroOffers(SUB, new Map([["USA", FREE_TRIAL]]));

    expect(result).toMatchObject({ created: 1, deleted: 1 });
    const order = api.calls.filter((c) => c.path.includes("subscriptionIntroductoryOffers")).map((c) => c.method);
    expect(order).toEqual(["DELETE", "POST"]);
  });

  it("reports replacing a time-limited offer with an always-on one", async () => {
    install([
      route(
        "GET",
        "/introductoryOffers",
        collection([introRecord({ id: "o1", territory: "USA", endDate: "2026-12-31" })]),
      ),
      route("DELETE", "/subscriptionIntroductoryOffers/o1", { status: 204 }),
      route("POST", "/subscriptionIntroductoryOffers", resource({ id: "o2", type: "subscriptionIntroductoryOffers" })),
    ]);

    const result = await syncIntroOffers(SUB, new Map([["USA", FREE_TRIAL]]));
    expect(result.notes.join(" ")).toMatch(/replaced a time-limited/);
  });

  /**
   * A paid offer needs a price point per territory. When one cannot be resolved
   * the old code deleted first and then failed to create, leaving the territory
   * with no offer at all.
   */
  it("keeps the existing offer when no price point resolves", async () => {
    const paid: IntroOffer = { mode: "PAY_UP_FRONT", duration: "ONE_MONTH", periods: 1, priceUsd: 4.99 };
    const api = install([
      route(
        "GET",
        "/introductoryOffers",
        collection([
          introRecord({
            id: "o1",
            territory: "JPN",
            mode: "PAY_UP_FRONT",
            duration: "ONE_MONTH",
            pricePointId: "pp-jpn",
          }),
        ]),
      ),
      // USA resolves, but its equalizations cover no other territory.
      route("GET", "/pricePoints", collection([
        { id: "pp-usa", type: "subscriptionPricePoints", attributes: { customerPrice: "4.99" } },
      ])),
      route("GET", "/equalizations", collection([])),
    ]);

    const result = await syncIntroOffers(SUB, new Map([["JPN", paid]]));

    expect(api.matching("DELETE", "/subscriptionIntroductoryOffers")).toHaveLength(0);
    expect(result.deleted).toBe(0);
    expect(result.created).toBe(0);
    expect(result.failures).toHaveLength(1);
    expect(result.failures[0]).toMatchObject({ territory: "JPN" });
  });

  it("uses the bulk endpoint for more than five deletions", async () => {
    const territories = ["USA", "AUT", "JPN", "EGY", "AUS", "CAN", "DEU"];
    const api = install([
      route(
        "GET",
        "/introductoryOffers",
        collection(territories.map((t, i) => introRecord({ id: `o${i}`, territory: t }))),
      ),
      route("DELETE", "/relationships/introductoryOffers", { status: 204 }),
    ]);

    const result = await syncIntroOffers(SUB, new Map(territories.map((t) => [t, null])));

    expect(result.deleted).toBe(7);
    expect(api.matching("DELETE", "/relationships/introductoryOffers")).toHaveLength(1);
  });

  /**
   * One rejected entry fails the whole batch and Apple says nothing about which.
   * The count used to be reported as the full batch size regardless.
   */
  it("falls back to per-offer deletes when the bulk call fails, and counts honestly", async () => {
    const territories = ["USA", "AUT", "JPN", "EGY", "AUS", "CAN", "DEU"];
    const api = install([
      route(
        "GET",
        "/introductoryOffers",
        collection(territories.map((t, i) => introRecord({ id: `o${i}`, territory: t }))),
      ),
      route("DELETE", "/relationships/introductoryOffers", {
        status: 409,
        body: { errors: [{ title: "conflict", detail: "one entry is not deletable" }] },
      }),
      // o3 keeps failing; every other single delete succeeds.
      route("DELETE", "/subscriptionIntroductoryOffers/o3", {
        status: 409,
        body: { errors: [{ title: "conflict", detail: "still referenced" }] },
      }),
      route("DELETE", "/subscriptionIntroductoryOffers/", { status: 204 }),
    ]);

    const result = await syncIntroOffers(SUB, new Map(territories.map((t) => [t, null])));

    expect(result.deleted).toBe(6);
    expect(result.failures.map((f) => f.territory)).toEqual(["EGY"]);
    expect(result.notes.join(" ")).toMatch(/bulk delete failed/);
    // Seven per-offer deletes, plus the sequential retry that runBatch gives the
    // one that failed before it is reported by name.
    expect(api.matching("DELETE", "/subscriptionIntroductoryOffers/")).toHaveLength(8);
  });

  it("treats a 404 on delete as already gone", async () => {
    install([
      route("GET", "/introductoryOffers", collection([introRecord({ id: "o1", territory: "USA" })])),
      route("DELETE", "/subscriptionIntroductoryOffers/o1", {
        status: 404,
        body: { errors: [{ title: "not found" }] },
      }),
    ]);

    const result = await syncIntroOffers(SUB, new Map([["USA", null]]));
    expect(result.deleted).toBe(1);
    expect(result.failures).toHaveLength(0);
  });
});

/* -------------------------------------------------------------------------- */

const promo: PromotionalOffer = {
  code: "WINBACK",
  name: "Winback",
  mode: "PAY_UP_FRONT",
  duration: "ONE_MONTH",
  periods: 1,
  basePriceUsd: 19.99,
  priceOverrides: {},
};

function promoRecord(overrides: Partial<Record<string, unknown>> = {}) {
  return {
    id: "promo-1",
    type: "subscriptionPromotionalOffers",
    attributes: {
      offerCode: promo.code,
      name: promo.name,
      offerMode: promo.mode,
      duration: promo.duration,
      numberOfPeriods: promo.periods,
      ...overrides,
    },
  };
}

/** Upstream prices for a promotional offer. */
function promoPrices(byTerritory: Record<string, number>) {
  const data = Object.keys(byTerritory).map((territory) => ({
    id: `price-${territory}`,
    type: "subscriptionPromotionalOfferPrices",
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

describe("syncPromotionalOffers", () => {
  it("leaves Apple alone when the document never pulled promotional offers", async () => {
    const api = install([]);
    expect(await syncPromotionalOffers(SUB, null, new Map())).toBeNull();
    expect(api.calls).toHaveLength(0);
  });

  /**
   * Re-pricing costs one price-point lookup per territory plus a PATCH. Doing it
   * unconditionally meant every push rewrote every offer and reported having
   * done so, even when nothing had changed.
   */
  it("does not reprice an offer that already holds the wanted prices", async () => {
    const api = install([
      route("GET", "/subscriptions/42/promotionalOffers", collection([promoRecord()])),
      route("GET", "/subscriptionPromotionalOffers/promo-1/prices", promoPrices({ USA: 19.99, AUT: 17.99 })),
    ]);

    const targets = new Map([["WINBACK", new Map([["USA", 19.99], ["AUT", 17.99]])]]);
    const result = await syncPromotionalOffers(SUB, [promo], targets);

    expect(result).toMatchObject({ unchanged: 1, repriced: 0, created: 0, deleted: 0 });
    expect(api.matching("PATCH", "/subscriptionPromotionalOffers")).toHaveLength(0);
  });

  it("reprices when a territory's price differs", async () => {
    const api = install([
      route("GET", "/subscriptions/42/promotionalOffers", collection([promoRecord()])),
      route("GET", "/subscriptionPromotionalOffers/promo-1/prices", promoPrices({ USA: 19.99, AUT: 15.99 })),
      route("GET", "/pricePoints", (call) => {
        const territory = new URL(call.url).searchParams.get("filter[territory]");
        return collection([
          { id: `pp-${territory}`, type: "subscriptionPricePoints", attributes: { customerPrice: "17.99" } },
        ]);
      }),
      route("PATCH", "/subscriptionPromotionalOffers/promo-1", resource(promoRecord())),
    ]);

    const targets = new Map([["WINBACK", new Map([["USA", 19.99], ["AUT", 17.99]])]]);
    const result = await syncPromotionalOffers(SUB, [promo], targets);

    expect(result).toMatchObject({ repriced: 1, unchanged: 0 });
    expect(api.matching("PATCH", "/subscriptionPromotionalOffers/promo-1")).toHaveLength(1);
  });

  it("ignores territories Apple has that the document does not", async () => {
    install([
      route("GET", "/subscriptions/42/promotionalOffers", collection([promoRecord()])),
      route("GET", "/subscriptionPromotionalOffers/promo-1/prices", promoPrices({ USA: 19.99, JPN: 3000 })),
    ]);

    const targets = new Map([["WINBACK", new Map([["USA", 19.99]])]]);
    const result = await syncPromotionalOffers(SUB, [promo], targets);
    expect(result).toMatchObject({ unchanged: 1, repriced: 0 });
  });

  it("refuses an immutable change instead of deleting and recreating", async () => {
    const api = install([
      route("GET", "/subscriptions/42/promotionalOffers", collection([promoRecord({ name: "Old name" })])),
    ]);

    await expect(syncPromotionalOffers(SUB, [promo], new Map())).rejects.toBeInstanceOf(
      ImmutablePromoError,
    );
    // Apple reserves the code forever, so nothing may be deleted on this path.
    expect(api.matching("DELETE", "/subscriptionPromotionalOffers")).toHaveLength(0);
  });

  it("deletes an offer that is only upstream and counts what it deleted", async () => {
    const api = install([
      route("GET", "/subscriptions/42/promotionalOffers", collection([promoRecord()])),
      route("DELETE", "/subscriptionPromotionalOffers/promo-1", { status: 204 }),
    ]);

    const result = await syncPromotionalOffers(SUB, [], new Map());
    expect(result).toMatchObject({ deleted: 1 });
    expect(api.matching("DELETE", "/subscriptionPromotionalOffers/promo-1")).toHaveLength(1);
  });

  it("reports an offer it could not price instead of silently skipping it", async () => {
    install([
      route("GET", "/subscriptions/42/promotionalOffers", collection([])),
      route("GET", "/pricePoints", collection([])),
    ]);

    const targets = new Map([["WINBACK", new Map([["USA", 19.99]])]]);
    const result = await syncPromotionalOffers(SUB, [promo], targets);

    expect(result).toMatchObject({ created: 0 });
    expect(result!.notes.join(" ")).toMatch(/WINBACK/);
  });
});
