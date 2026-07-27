import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll } from "vitest";

/**
 * Test environment.
 *
 * Two things have to be true before a single module is imported, and both are
 * about not touching anything real:
 *
 * 1. `PRICING_STUDIO_ROOT` points at a fresh temporary directory. The workspace
 *    root is resolved once, at import time, from this variable — so setting it
 *    here is what keeps a test that calls `deleteApp` from deleting the user's
 *    catalog. Vitest runs each file in its own worker, so each file gets its own
 *    directory.
 *
 * 2. App Store Connect credentials are present as environment variables. The
 *    credential loader falls back to the macOS Keychain, where the real signing
 *    key lives; providing a throwaway key here means it never gets that far, and
 *    no test can accidentally sign a request Apple would accept.
 */

const workspace = fs.mkdtempSync(path.join(os.tmpdir(), "pricing-studio-test-"));
process.env.PRICING_STUDIO_ROOT = workspace;

export const TEST_WORKSPACE = workspace;

const { privateKey } = crypto.generateKeyPairSync("ec", { namedCurve: "P-256" });
process.env.ASC_KEY_ID = "TESTKEYID01";
process.env.ASC_ISSUER_ID = "00000000-0000-0000-0000-000000000000";
process.env.ASC_PRIVATE_KEY_PEM = privateKey
  .export({ type: "pkcs8", format: "pem" })
  .toString();

afterAll(() => {
  fs.rmSync(workspace, { recursive: true, force: true });
});
