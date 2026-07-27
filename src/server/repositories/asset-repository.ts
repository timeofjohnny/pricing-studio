import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { paths, resolveAssetPath, toWorkspaceRelative } from "../workspace/paths";

/**
 * Review screenshots. Apple accepts one image per product; the studio stores them
 * under `assets/` and records a workspace-relative path in the document.
 */

const MAX_BYTES = 5 * 1024 * 1024;
const ALLOWED_EXTENSIONS = new Set([".png", ".jpg", ".jpeg"]);

const MIME_BY_EXTENSION: Record<string, string> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
};

export class InvalidAssetError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "InvalidAssetError";
  }
}

export interface StoredAsset {
  /** Workspace-relative path, e.g. `assets/paywall-a1b2c3d4.png`. */
  readonly path: string;
  readonly bytes: number;
}

export async function saveScreenshot(fileName: string, data: Buffer): Promise<StoredAsset> {
  const extension = path.extname(fileName).toLowerCase();
  if (!ALLOWED_EXTENSIONS.has(extension)) {
    throw new InvalidAssetError("Only PNG and JPEG screenshots are accepted");
  }
  if (data.length === 0) throw new InvalidAssetError("The file is empty");
  if (data.length > MAX_BYTES) {
    throw new InvalidAssetError(`The file is larger than ${MAX_BYTES / 1024 / 1024} MB`);
  }

  // Content hash in the name: re-uploading the same image reuses one file, and a
  // changed image never collides with the old one in a browser cache.
  const digest = crypto.createHash("sha256").update(data).digest("hex").slice(0, 12);
  const base = path
    .basename(fileName, extension)
    .replace(/[^a-zA-Z0-9._-]/g, "-")
    .slice(0, 40) || "screenshot";
  const stored = `${base}-${digest}${extension}`;

  await fs.mkdir(paths.assets, { recursive: true });
  await fs.writeFile(path.join(paths.assets, stored), data);

  return { path: toWorkspaceRelative(path.join(paths.assets, stored)), bytes: data.length };
}

export interface AssetContent {
  readonly data: Buffer;
  readonly fileName: string;
  readonly contentType: string;
}

export async function readAsset(relativePath: string): Promise<AssetContent | null> {
  const resolved = resolveAssetPath(relativePath);
  if (!resolved) return null;
  try {
    const data = await fs.readFile(resolved);
    const extension = path.extname(resolved).toLowerCase();
    return {
      data,
      fileName: path.basename(resolved),
      contentType: MIME_BY_EXTENSION[extension] ?? "application/octet-stream",
    };
  } catch {
    return null;
  }
}
