import { afterEach, describe, expect, it } from "vitest";
import { makeDocument, makePricingContext, makeProduct } from "@/test/factories";
import { collection, installAscMock, route, type AscHandler, type AscMock } from "@/test/asc-mock";
import { introOfferTargets, PushCancelledError, pushToAsc } from "./push";

/**
 * Push behaviour that does not depend on a full catalog round trip: what the
 * push refuses to do quietly, and what stops it.
 */

let mock: AscMock | null = null;

afterEach(() => {
  mock?.restore();
  mock = null;
});

function install(handlers: AscHandler[]): AscMock {
  mock = installAscMock(handlers);
  return mock;
}

const territories = route(
  "GET",
  "/v1/territories",
  collection([{ id: "USA", type: "territories" }, { id: "AUT", type: "territories" }]),
);

const noScreenshot = async () => null;

describe("introOfferTargets", () => {
  it("uses the product default where no override exists", () => {
    const product = makeProduct({
      introOffer: { mode: "FREE_TRIAL", duration: "THREE_DAYS", periods: 1 },
    });
    expect(introOfferTargets(product, ["USA", "AUT"]).get("AUT")).toMatchObject({
      mode: "FREE_TRIAL",
    });
  });

  /** An explicit null means "no offer here", which is not the same as absent. */
  it("honours an explicit null override", () => {
    const product = makeProduct({
      introOffer: { mode: "FREE_TRIAL", duration: "THREE_DAYS", periods: 1 },
      introOfferOverrides: { AUT: null },
    });
    const targets = introOfferTargets(product, ["USA", "AUT"]);
    expect(targets.get("AUT")).toBeNull();
    expect(targets.get("USA")).toMatchObject({ mode: "FREE_TRIAL" });
  });
});

describe("pushToAsc", () => {
  it("refuses to run without an App Store Connect app id", async () => {
    install([]);
    await expect(
      pushToAsc({
        document: makeDocument({ ascAppId: "" }),
        pricing: makePricingContext(),
        loadScreenshot: noScreenshot,
      }),
    ).rejects.toThrow(/app id/i);
  });

  /**
   * Subscriptions are pushed by walking the groups; in-app purchases by walking
   * what is left that is not a subscription. A subscription in no group fell
   * between the two loops: skipped entirely, and the push still said it was ok.
   */
  it("fails loudly for a subscription that belongs to no group", async () => {
    install([territories]);

    const events: string[] = [];
    const summary = await pushToAsc({
      document: makeDocument({ subscriptionGroups: [] }),
      pricing: makePricingContext(),
      loadScreenshot: noScreenshot,
      report: (event) => events.push(`${event.level}: ${event.message}`),
    });

    expect(summary.ok).toBe(false);
    expect(summary.errors).toBe(1);
    expect(events.join("\n")).toMatch(/no subscription group/);
  });

  it("says nothing about a non-subscription product outside every group", async () => {
    const document = makeDocument({
      subscriptionGroups: [],
      products: [
        makeProduct({
          productId: "com.example.app.lifetime",
          kind: "NON_CONSUMABLE",
          subscriptionPeriod: undefined,
        }),
      ],
    });

    install([
      territories,
      // The in-app purchase path runs; stub just enough for it to look up.
      route("GET", "/inAppPurchasesV2", collection([])),
      route("POST", "/v2/inAppPurchases", {
        body: { data: { id: "iap-1", type: "inAppPurchases" } },
      }),
      route("GET", "/inAppPurchaseLocalizations", collection([])),
      route("GET", "/iapPriceSchedule", collection([])),
      route("GET", "/pricePoints", collection([])),
      route("PATCH", "/v2/inAppPurchases/iap-1", { body: { data: { id: "iap-1", type: "x" } } }),
      route("POST", "/inAppPurchasePriceSchedules", { body: { data: { id: "sched", type: "x" } } }),
      route("GET", "/v2/inAppPurchases/iap-1", { body: { data: { id: "iap-1", type: "x" } } }),
    ]);

    const events: string[] = [];
    await pushToAsc({
      document,
      pricing: makePricingContext(),
      loadScreenshot: noScreenshot,
      report: (event) => events.push(event.message),
    }).catch(() => undefined);

    expect(events.join("\n")).not.toMatch(/no subscription group/);
  });

  /**
   * Cancelling used to suppress the log while the push kept writing to Apple for
   * up to fifteen minutes. It now stops at the next stage boundary.
   */
  it("stops when the signal is already aborted", async () => {
    install([territories]);

    const controller = new AbortController();
    controller.abort();

    await expect(
      pushToAsc({
        document: makeDocument(),
        pricing: makePricingContext(),
        loadScreenshot: noScreenshot,
        signal: controller.signal,
      }),
    ).rejects.toBeInstanceOf(PushCancelledError);
  });

  it("stops mid-run and does not write past the abort", async () => {
    const controller = new AbortController();
    const api = install([
      territories,
      route("GET", "/subscriptionGroups", () => {
        // Abort as soon as Apple is first consulted about the catalog.
        controller.abort();
        return collection([]);
      }),
      route("POST", "/v1/subscriptionGroups", {
        body: { data: { id: "grp-1", type: "subscriptionGroups" } },
      }),
    ]);

    await expect(
      pushToAsc({
        document: makeDocument(),
        pricing: makePricingContext(),
        loadScreenshot: noScreenshot,
        signal: controller.signal,
      }),
    ).rejects.toBeInstanceOf(PushCancelledError);

    // The group is created before the first stage boundary, but nothing beyond
    // it — no localizations, prices, offers or screenshots.
    expect(api.matching("PATCH", "/")).toHaveLength(0);
    expect(api.matching("POST", "/subscriptionIntroductoryOffers")).toHaveLength(0);
  });

  it("skips a category the caller asked to skip", async () => {
    const api = install([
      territories,
      route("GET", "/subscriptionGroups", collection([])),
      route("POST", "/v1/subscriptionGroups", {
        body: { data: { id: "grp-1", type: "subscriptionGroups" } },
      }),
      route("GET", "/subscriptions", collection([])),
      route("POST", "/v1/subscriptions", {
        body: { data: { id: "sub-1", type: "subscriptions" } },
      }),
      route("GET", "/subscriptionLocalizations", collection([])),
      route("GET", "/introductoryOffers", collection([])),
      route("GET", "/promotionalOffers", collection([])),
      route("GET", "/prices", collection([])),
      route("GET", "/pricePoints", collection([])),
      route("GET", "/appStoreReviewScreenshot", { status: 404, body: { errors: [{ title: "none" }] } }),
      route("PATCH", "/v1/subscriptions/sub-1", { body: { data: { id: "sub-1", type: "x" } } }),
      route("POST", "/v1/subscriptionAvailabilities", { body: { data: { id: "av", type: "x" } } }),
      route("GET", "/subscriptionAvailability", { status: 404, body: { errors: [{ title: "none" }] } }),
      route("POST", "/v1/subscriptionPrices", { body: { data: { id: "pr", type: "x" } } }),
      route("POST", "/v1/subscriptionLocalizations", { body: { data: { id: "loc", type: "x" } } }),
    ]);

    const events: string[] = [];
    await pushToAsc({
      document: makeDocument(),
      pricing: makePricingContext(),
      loadScreenshot: noScreenshot,
      skip: new Set(["pricing", "intro-offers", "promo-offers", "screenshots", "availability"]),
      report: (event) => events.push(event.message),
    });

    expect(api.matching("POST", "/v1/subscriptionPrices")).toHaveLength(0);
    expect(events.join("\n")).toMatch(/Skipping/);
  });
});
