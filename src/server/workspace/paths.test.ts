import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  appDir,
  appFile,
  historyDir,
  paths,
  presetFile,
  resolveAssetPath,
  templateFile,
  UnsafePathError,
  WORKSPACE_ROOT,
} from "./paths";

/**
 * Path safety.
 *
 * Two real incidents live here: an unauthenticated route that served the App
 * Store Connect private key, and a delete that resolved to the workspace root.
 */

describe("safe path segments", () => {
  const builders: Array<[string, (value: string) => string]> = [
    ["appDir", appDir],
    ["appFile", appFile],
    ["historyDir", historyDir],
    ["presetFile", presetFile],
    ["templateFile", templateFile],
  ];

  // "." and ".." pass a plain [A-Za-z0-9._-]+ check and resolve to the parent
  // directory, which is how a delete could have taken the whole workspace.
  const dangerous = ["..", ".", "", "../..", "a/b", "a\\b", "/etc/passwd"];

  for (const [name, build] of builders) {
    for (const value of dangerous) {
      it(`${name} refuses ${JSON.stringify(value)}`, () => {
        expect(() => build(value)).toThrow(UnsafePathError);
      });
    }
  }

  it("accepts an ordinary bundle id", () => {
    expect(appDir("com.example.app")).toBe(path.join(paths.apps, "com.example.app"));
    expect(appFile("com.example.app")).toBe(path.join(paths.apps, "com.example.app", "app.json"));
  });

  it("keeps a built path inside its parent directory", () => {
    for (const [, build] of builders) {
      expect(build("com.example.app").startsWith(WORKSPACE_ROOT + path.sep)).toBe(true);
    }
  });
});

describe("asset paths", () => {
  it("resolves a real asset", () => {
    expect(resolveAssetPath("assets/paywall.png")).toBe(path.join(paths.assets, "paywall.png"));
  });

  it("resolves a nested asset", () => {
    expect(resolveAssetPath("assets/shots/a.png")).toBe(
      path.join(paths.assets, "shots", "a.png"),
    );
  });

  // Being inside the workspace is not enough: the root also holds .env.local
  // with the signing key, every app document and the studio config.
  const refused = [
    ".env.local",
    ".env.example",
    ".studio/config.json",
    ".studio/history/com.example.app/x.json",
    "apps/com.example.app/app.json",
    "assets/../.env.local",
    "assets/../../../../etc/passwd",
    "../outside.png",
    "/etc/passwd",
    "assets",
  ];

  for (const value of refused) {
    it(`refuses ${JSON.stringify(value)}`, () => {
      expect(resolveAssetPath(value)).toBeNull();
    });
  }

  it("refuses a sibling directory that merely starts with the same name", () => {
    expect(resolveAssetPath("assets-private/key.pem")).toBeNull();
  });
});
