import { afterEach, describe, expect, it } from "vitest";
import { makeDocument, makeProduct } from "@/test/factories";
import { collection, installAscMock, route, type AscHandler, type AscMock } from "@/test/asc-mock";
import { isCategorySafe } from "./contract";
import { buildPushPlan } from "./plan";

/**
 * The dry run. Categories containing a deletion or a blocked change default to
 * off in the UI, so what the plan says decides what a click can destroy.
 */

let mock: AscMock | null = null;

afterEach(() => {
  mock?.restore();
  mock = null;
});

function install(handlers: AscHandler[] = []): AscMock {
  mock = installAscMock([
    route("GET", "/subscriptionGroups", collection([])),
    route("GET", "/promotionalOffers", collection([])),
    route("GET", "/subscriptions", collection([])),
    ...handlers,
  ]);
  return mock;
}

describe("buildPushPlan", () => {
  it("refuses without an App Store Connect app id", async () => {
    install();
    await expect(buildPushPlan(makeDocument({ ascAppId: "" }))).rejects.toThrow(/app id/i);
  });

  it("plans the group and its subscription", async () => {
    install();
    const plan = await buildPushPlan(makeDocument());
    const targets = plan.products.ops.map((op) => op.target);
    expect(targets).toContain('group "Example Pro"');
    expect(targets).toContain("com.example.app.yearly");
  });

  /**
   * Apple creates subscriptions inside a group and nowhere else, so one that
   * belongs to no group cannot be pushed at all. It used to appear in neither
   * the plan nor the log.
   */
  it("marks a subscription outside every group as blocked", async () => {
    install();
    const plan = await buildPushPlan(makeDocument({ subscriptionGroups: [] }));

    const blocked = plan.products.ops.filter((op) => op.kind === "blocked");
    expect(blocked).toHaveLength(1);
    expect(blocked[0]).toMatchObject({ target: "com.example.app.yearly" });
    expect(blocked[0]!.detail).toMatch(/subscription group/);
  });

  it("keeps a category with a blocked op switched off by default", async () => {
    install();
    const plan = await buildPushPlan(makeDocument({ subscriptionGroups: [] }));
    expect(isCategorySafe(plan, "products")).toBe(false);
  });

  it("treats an ordinary plan as safe to run", async () => {
    install();
    const plan = await buildPushPlan(makeDocument());
    expect(isCategorySafe(plan, "products")).toBe(true);
  });

  it("plans a non-subscription product without blocking it", async () => {
    install();
    const plan = await buildPushPlan(
      makeDocument({
        subscriptionGroups: [],
        products: [
          makeProduct({
            productId: "com.example.app.lifetime",
            kind: "NON_CONSUMABLE",
            subscriptionPeriod: undefined,
          }),
        ],
      }),
    );

    expect(plan.products.ops.filter((op) => op.kind === "blocked")).toHaveLength(0);
    expect(plan.products.ops.map((op) => op.target)).toContain("com.example.app.lifetime");
  });

  it("counts pinned prices in the pricing plan", async () => {
    install();
    const plan = await buildPushPlan(
      makeDocument({ products: [makeProduct({ priceOverrides: { JPN: 3000, AUT: 35 } })] }),
    );
    expect(plan.pricing.ops[0]!.detail).toMatch(/2 manual override/);
  });
});
