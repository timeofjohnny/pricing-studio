import fs from "node:fs/promises";
import { beforeEach, describe, expect, it } from "vitest";
import { makeDocument, makeProduct } from "@/test/factories";
import { readApp } from "../repositories/app-repository";
import { readConfig } from "../repositories/config-repository";
import { paths } from "../workspace/paths";
import { createApp } from "./app-service";
import { createAppFromPull } from "./sync-service";

/**
 * Bringing an app in from App Store Connect.
 *
 * A pull into an app that already exists never reaches disk here: it goes to the
 * editor as unsaved changes. Only a brand new app is written.
 */

beforeEach(async () => {
  await fs.rm(paths.apps, { recursive: true, force: true });
  await fs.rm(paths.config, { force: true });
});

describe("createAppFromPull", () => {
  it("writes the pulled document and opens it", async () => {
    const pulled = makeDocument({ bundleId: "com.pulled.app", name: "Pulled" });

    const saved = await createAppFromPull(pulled);

    expect(saved.bundleId).toBe("com.pulled.app");
    expect((await readApp("com.pulled.app")).products).toHaveLength(1);
    expect((await readConfig()).activeAppId).toBe("com.pulled.app");
  });

  /**
   * Between the preview and the apply the app may have appeared locally. Writing
   * anyway would overwrite a document the user never saw a diff for.
   */
  it("refuses to overwrite an app that already exists", async () => {
    await createApp({ bundleId: "com.pulled.app", name: "Local" });

    await expect(
      createAppFromPull(makeDocument({ bundleId: "com.pulled.app", name: "Remote" })),
    ).rejects.toThrow(/already exists/);

    expect((await readApp("com.pulled.app")).name).toBe("Local");
  });

  it("validates the document before writing", async () => {
    const broken = { ...makeDocument(), ascAppId: "not numeric" };
    await expect(createAppFromPull(broken)).rejects.toThrow();
  });

  it("preserves pinned prices from the pull", async () => {
    const pulled = makeDocument({
      bundleId: "com.pulled.app",
      products: [makeProduct({ priceOverrides: { JPN: 3000 } })],
    });

    await createAppFromPull(pulled);

    expect((await readApp("com.pulled.app")).products[0]!.priceOverrides).toEqual({ JPN: 3000 });
  });
});
