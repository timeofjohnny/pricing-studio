import { execFileSync } from "node:child_process";

/**
 * App Store Connect API credentials.
 *
 * Resolution order is environment first, macOS Keychain second. The Keychain
 * path exists so the private key never has to sit in a dotfile: store it with
 *
 *   security add-generic-password -s pricing-studio -a ASC_PRIVATE_KEY_PEM -w "$(cat key.p8)"
 */

const KEYCHAIN_SERVICE = "pricing-studio";

export interface AscCredentials {
  readonly keyId: string;
  readonly issuerId: string;
  readonly privateKeyPem: string;
}

export class MissingCredentialsError extends Error {
  readonly missing: readonly string[];

  constructor(missing: readonly string[]) {
    super(
      `App Store Connect credentials missing: ${missing.join(", ")}. ` +
        `Set them in .env.local, or store them in the macOS Keychain under service "${KEYCHAIN_SERVICE}".`,
    );
    this.name = "MissingCredentialsError";
    this.missing = missing;
  }
}

function readFromKeychain(account: string): string | null {
  if (process.platform !== "darwin") return null;
  try {
    return execFileSync("security", ["find-generic-password", "-s", KEYCHAIN_SERVICE, "-a", account, "-w"], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).replace(/\n$/, "");
  } catch {
    return null;
  }
}

function read(name: string): string | null {
  const fromEnv = process.env[name];
  if (fromEnv && fromEnv.trim()) return fromEnv.trim();
  return readFromKeychain(name);
}

let cached: AscCredentials | null = null;

export function loadCredentials(): AscCredentials {
  if (cached) return cached;

  const keyId = read("ASC_KEY_ID");
  const issuerId = read("ASC_ISSUER_ID");
  const privateKeyPem = read("ASC_PRIVATE_KEY_PEM");

  const missing: string[] = [];
  if (!keyId) missing.push("ASC_KEY_ID");
  if (!issuerId) missing.push("ASC_ISSUER_ID");
  if (!privateKeyPem) missing.push("ASC_PRIVATE_KEY_PEM");
  if (missing.length > 0) throw new MissingCredentialsError(missing);

  cached = {
    keyId: keyId!,
    issuerId: issuerId!,
    // Tolerate keys pasted as a single line with escaped newlines.
    privateKeyPem: privateKeyPem!.replace(/\\n/g, "\n"),
  };
  return cached;
}

export function hasCredentials(): boolean {
  try {
    loadCredentials();
    return true;
  } catch {
    return false;
  }
}
