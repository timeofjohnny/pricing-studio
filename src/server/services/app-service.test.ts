import fs from "node:fs/promises";
import path from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { listSnapshots } from "../repositories/history-repository";
import { readApp } from "../repositories/app-repository";
import { readConfig } from "../repositories/config-repository";
import { paths } from "../workspace/paths";
import { ConflictError, createApp, deleteApp, saveApp, setActiveApp } from "./app-service";

/**
 * Documents on disk.
 *
 * These run against a throwaway workspace created by the test setup — the same
 * `PRICING_STUDIO_ROOT` the app reads. That is what makes it safe to exercise
 * `deleteApp` at all.
 */

beforeEach(async () => {
  await fs.rm(paths.apps, { recursive: true, force: true });
  await fs.rm(paths.history, { recursive: true, force: true });
  await fs.rm(paths.config, { force: true });
});

describe("createApp", () => {
  it("writes a document and makes it active", async () => {
    const app = await createApp({ bundleId: "com.example.app", name: "Example" });

    expect(app.bundleId).toBe("com.example.app");
    expect((await readApp("com.example.app")).name).toBe("Example");
    expect((await readConfig()).activeAppId).toBe("com.example.app");
  });

  it("refuses to overwrite an existing app", async () => {
    await createApp({ bundleId: "com.example.app" });
    await expect(createApp({ bundleId: "com.example.app" })).rejects.toBeInstanceOf(ConflictError);
  });
});

describe("saveApp", () => {
  it("persists changes", async () => {
    const app = await createApp({ bundleId: "com.example.app" });
    await saveApp({ document: { ...app, name: "Renamed" } });
    expect((await readApp("com.example.app")).name).toBe("Renamed");
  });

  /** Every overwrite is recoverable, which is what the History screen offers. */
  it("snapshots the previous version before overwriting", async () => {
    const app = await createApp({ bundleId: "com.example.app", name: "First" });
    await saveApp({ document: { ...app, name: "Second" } });

    const snapshots = await listSnapshots("com.example.app");
    expect(snapshots).toHaveLength(1);
    expect(snapshots[0]!.reason).toBe("save");
  });

  /**
   * Ids used to be truncated to the second, so two saves inside one second
   * produced the same filename and the second silently destroyed the first —
   * exactly the rapid-edit case snapshots exist for.
   */
  it("keeps every snapshot when several saves land in the same second", async () => {
    const app = await createApp({ bundleId: "com.example.app" });
    for (let i = 0; i < 5; i++) {
      await saveApp({ document: { ...app, name: `Save ${i}` } });
    }

    const snapshots = await listSnapshots("com.example.app");
    expect(snapshots).toHaveLength(5);
    expect(new Set(snapshots.map((s) => s.id)).size).toBe(5);
  });

  it("moves the folder when the bundle id changes", async () => {
    const app = await createApp({ bundleId: "com.example.app" });
    await saveApp({ document: { ...app, bundleId: "com.example.renamed" }, previousBundleId: app.bundleId });

    expect((await readApp("com.example.renamed")).bundleId).toBe("com.example.renamed");
    await expect(readApp("com.example.app")).rejects.toThrow();
    expect((await readConfig()).activeAppId).toBe("com.example.renamed");
  });

  it("refuses a rename onto an existing app", async () => {
    const app = await createApp({ bundleId: "com.example.app" });
    await createApp({ bundleId: "com.example.other" });

    await expect(
      saveApp({ document: { ...app, bundleId: "com.example.other" }, previousBundleId: app.bundleId }),
    ).rejects.toBeInstanceOf(ConflictError);

    // Neither document may be damaged by the refusal.
    expect((await readApp("com.example.app")).bundleId).toBe("com.example.app");
    expect((await readApp("com.example.other")).bundleId).toBe("com.example.other");
  });

  it("validates the document before writing", async () => {
    const app = await createApp({ bundleId: "com.example.app" });
    await expect(
      saveApp({ document: { ...app, ascAppId: "not a number" } }),
    ).rejects.toThrow();
  });
});

describe("deleteApp", () => {
  it("removes only the named app", async () => {
    await createApp({ bundleId: "com.example.app" });
    await createApp({ bundleId: "com.example.other" });

    await deleteApp("com.example.app");

    await expect(readApp("com.example.app")).rejects.toThrow();
    expect((await readApp("com.example.other")).bundleId).toBe("com.example.other");
  });

  it("snapshots before deleting", async () => {
    await createApp({ bundleId: "com.example.app" });
    await deleteApp("com.example.app");

    const snapshots = await listSnapshots("com.example.app");
    expect(snapshots.map((s) => s.reason)).toContain("delete-app");
  });

  /**
   * The delete resolves a directory from a caller-supplied name. ".." used to
   * pass validation and resolve to the workspace root.
   */
  it("cannot be talked into deleting the workspace", async () => {
    await createApp({ bundleId: "com.example.app" });

    await expect(deleteApp("..")).rejects.toThrow();
    await expect(deleteApp("../..")).rejects.toThrow();

    expect((await readApp("com.example.app")).bundleId).toBe("com.example.app");
    await expect(fs.access(paths.apps)).resolves.toBeUndefined();
  });

  it("hands the active slot to another app", async () => {
    await createApp({ bundleId: "com.example.app" });
    await createApp({ bundleId: "com.example.other" });
    await setActiveApp("com.example.other");

    await deleteApp("com.example.other");

    expect((await readConfig()).activeAppId).toBe("com.example.app");
  });
});

describe("workspace layout", () => {
  it("keeps documents under apps/<bundleId>/app.json", async () => {
    await createApp({ bundleId: "com.example.app" });
    const file = path.join(paths.apps, "com.example.app", "app.json");
    await expect(fs.access(file)).resolves.toBeUndefined();
  });
});
