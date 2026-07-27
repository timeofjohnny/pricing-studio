import crypto from "node:crypto";
import { afterEach, describe, expect, it } from "vitest";
import { installAscMock, resource, route, type AscHandler, type AscMock } from "@/test/asc-mock";
import { ScreenshotLostError, uploadSubscriptionScreenshot } from "./screenshots";

/**
 * Review screenshots.
 *
 * Apple allows one per product, so replacing it used to mean deleting the old
 * one and then hoping a reservation, N chunk uploads and a commit all succeed.
 * Any failure in that chain left the product with no screenshot at all, and the
 * push reported a warning and carried on.
 */

const SUB = "42";
const IMAGE = Buffer.from("a fake png");
const CHECKSUM = crypto.createHash("md5").update(IMAGE).digest("hex");

let mock: AscMock | null = null;

afterEach(() => {
  mock?.restore();
  mock = null;
});

function install(handlers: AscHandler[]): AscMock {
  mock = installAscMock(handlers);
  return mock;
}

/** The existing screenshot Apple reports for the product. */
function existing(checksum: string, id = "shot-old") {
  return resource({
    id,
    type: "subscriptionAppStoreReviewScreenshots",
    attributes: { sourceFileChecksum: checksum, assetDeliveryState: { state: "COMPLETE" } },
  });
}

/** A reservation that asks for one chunk upload. */
function reservation(id = "shot-new") {
  return resource({
    id,
    type: "subscriptionAppStoreReviewScreenshots",
    attributes: {
      uploadOperations: [
        { url: "https://upload.apple.test/chunk", method: "PUT", offset: 0, length: IMAGE.length },
      ],
    },
  });
}

const uploadOk = route("PUT", "/chunk", { status: 200 });

describe("uploadSubscriptionScreenshot", () => {
  it("does nothing when the checksum already matches", async () => {
    const api = install([route("GET", "/appStoreReviewScreenshot", existing(CHECKSUM))]);

    expect(await uploadSubscriptionScreenshot(SUB, IMAGE, "shot.png")).toBe("unchanged");
    expect(api.matching("POST", "/subscriptionAppStoreReviewScreenshots")).toHaveLength(0);
    expect(api.matching("DELETE", "/subscriptionAppStoreReviewScreenshots")).toHaveLength(0);
  });

  it("re-uploads when the stored asset failed processing", async () => {
    install([
      route(
        "GET",
        "/appStoreReviewScreenshot",
        resource({
          id: "shot-old",
          type: "subscriptionAppStoreReviewScreenshots",
          attributes: {
            sourceFileChecksum: CHECKSUM,
            assetDeliveryState: { state: "PROCESSING_FAILED" },
          },
        }),
      ),
      route("POST", "/subscriptionAppStoreReviewScreenshots", reservation()),
      uploadOk,
      route("PATCH", "/subscriptionAppStoreReviewScreenshots/shot-new", resource({ id: "shot-new", type: "x" })),
      route("DELETE", "/subscriptionAppStoreReviewScreenshots/shot-old", { status: 204 }),
    ]);

    expect(await uploadSubscriptionScreenshot(SUB, IMAGE, "shot.png")).toBe("replaced");
  });

  it("creates one when the product has none", async () => {
    const api = install([
      route("GET", "/appStoreReviewScreenshot", { status: 404, body: { errors: [{ title: "none" }] } }),
      route("POST", "/subscriptionAppStoreReviewScreenshots", reservation()),
      uploadOk,
      route("PATCH", "/subscriptionAppStoreReviewScreenshots/shot-new", resource({ id: "shot-new", type: "x" })),
    ]);

    expect(await uploadSubscriptionScreenshot(SUB, IMAGE, "shot.png")).toBe("created");
    expect(api.matching("DELETE", "/subscriptionAppStoreReviewScreenshots")).toHaveLength(0);
  });

  /** The whole point of the fix: the replacement lands before the old one goes. */
  it("uploads the replacement before deleting the previous screenshot", async () => {
    const api = install([
      route("GET", "/appStoreReviewScreenshot", existing("a-different-checksum")),
      route("POST", "/subscriptionAppStoreReviewScreenshots", reservation()),
      uploadOk,
      route("PATCH", "/subscriptionAppStoreReviewScreenshots/shot-new", resource({ id: "shot-new", type: "x" })),
      route("DELETE", "/subscriptionAppStoreReviewScreenshots/shot-old", { status: 204 }),
    ]);

    expect(await uploadSubscriptionScreenshot(SUB, IMAGE, "shot.png")).toBe("replaced");

    const sequence = api.calls
      .filter((c) => ["POST", "PATCH", "DELETE"].includes(c.method))
      .map((c) => c.method);
    expect(sequence).toEqual(["POST", "PATCH", "DELETE"]);
  });

  it("leaves the old screenshot in place when the upload fails", async () => {
    const api = install([
      route("GET", "/appStoreReviewScreenshot", existing("a-different-checksum")),
      route("POST", "/subscriptionAppStoreReviewScreenshots", reservation()),
      route("PUT", "/chunk", { status: 500 }),
      // The half-made reservation is cleaned up; the original must survive.
      route("DELETE", "/subscriptionAppStoreReviewScreenshots/shot-new", { status: 204 }),
    ]);

    await expect(uploadSubscriptionScreenshot(SUB, IMAGE, "shot.png")).rejects.toThrow();
    expect(api.matching("DELETE", "/subscriptionAppStoreReviewScreenshots/shot-old")).toHaveLength(0);
  });

  it("removes the half-made reservation so the next attempt is not refused", async () => {
    const api = install([
      route("GET", "/appStoreReviewScreenshot", { status: 404, body: { errors: [{ title: "none" }] } }),
      route("POST", "/subscriptionAppStoreReviewScreenshots", reservation()),
      route("PUT", "/chunk", { status: 500 }),
      route("DELETE", "/subscriptionAppStoreReviewScreenshots/shot-new", { status: 204 }),
    ]);

    await expect(uploadSubscriptionScreenshot(SUB, IMAGE, "shot.png")).rejects.toThrow();
    expect(api.matching("DELETE", "/subscriptionAppStoreReviewScreenshots/shot-new")).toHaveLength(1);
  });

  /** Apple may insist on one asset at a time; then the delete has to come first. */
  it("deletes first only when Apple refuses a second asset", async () => {
    let posts = 0;
    const api = install([
      route("GET", "/appStoreReviewScreenshot", existing("a-different-checksum")),
      route("POST", "/subscriptionAppStoreReviewScreenshots", () => {
        posts += 1;
        return posts === 1
          ? { status: 409, body: { errors: [{ title: "conflict", detail: "one screenshot allowed" }] } }
          : reservation();
      }),
      uploadOk,
      route("PATCH", "/subscriptionAppStoreReviewScreenshots/shot-new", resource({ id: "shot-new", type: "x" })),
      route("DELETE", "/subscriptionAppStoreReviewScreenshots/shot-old", { status: 204 }),
    ]);

    expect(await uploadSubscriptionScreenshot(SUB, IMAGE, "shot.png")).toBe("replaced");

    const sequence = api.calls
      .filter((c) => ["POST", "DELETE", "PATCH"].includes(c.method))
      .map((c) => `${c.method} ${c.path.split("/").pop()}`);
    expect(sequence).toEqual([
      "POST subscriptionAppStoreReviewScreenshots",
      "DELETE shot-old",
      "POST subscriptionAppStoreReviewScreenshots",
      "PATCH shot-new",
    ]);
  });

  it("retries once after the forced delete", async () => {
    let posts = 0;
    install([
      route("GET", "/appStoreReviewScreenshot", existing("a-different-checksum")),
      route("POST", "/subscriptionAppStoreReviewScreenshots", () => {
        posts += 1;
        if (posts === 1) return { status: 409, body: { errors: [{ title: "conflict" }] } };
        if (posts === 2) return { status: 500, body: { errors: [{ title: "server" }] } };
        return reservation();
      }),
      uploadOk,
      route("PATCH", "/subscriptionAppStoreReviewScreenshots/shot-new", resource({ id: "shot-new", type: "x" })),
      route("DELETE", "/subscriptionAppStoreReviewScreenshots/shot-old", { status: 204 }),
    ]);

    expect(await uploadSubscriptionScreenshot(SUB, IMAGE, "shot.png")).toBe("replaced");
  });

  /**
   * When the retry fails too the product really is left without a screenshot.
   * That is a distinct error so the push can fail rather than warn.
   */
  it("reports the loss when the replacement cannot be uploaded at all", async () => {
    install([
      route("GET", "/appStoreReviewScreenshot", existing("a-different-checksum")),
      route("POST", "/subscriptionAppStoreReviewScreenshots", () => ({
        status: 409,
        body: { errors: [{ title: "conflict" }] },
      })),
      route("DELETE", "/subscriptionAppStoreReviewScreenshots/shot-old", { status: 204 }),
    ]);

    await expect(uploadSubscriptionScreenshot(SUB, IMAGE, "shot.png")).rejects.toBeInstanceOf(
      ScreenshotLostError,
    );
  });
});
