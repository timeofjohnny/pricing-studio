import fs from "node:fs/promises";
import path from "node:path";
import { appDocumentSchema, type AppDocument } from "@/core/domain/schema";
import {
  DocumentNotFoundError,
  fileExists,
  listDirectories,
  readValidated,
  writeJsonFile,
} from "../workspace/json-store";
import { appDir, appFile, paths } from "../workspace/paths";

/**
 * Persistence for app documents — one directory per bundle id, holding an
 * `app.json`. The directory name and the document's `bundleId` are kept in sync
 * so the folder tree stays readable.
 */

export interface AppSummary {
  readonly bundleId: string;
  readonly name: string;
  readonly ascAppId: string;
  readonly productCount: number;
  readonly territoryCount: number;
  readonly updatedAt: string;
}

export async function listAppIds(): Promise<string[]> {
  return listDirectories(paths.apps);
}

export async function listApps(): Promise<AppSummary[]> {
  const ids = await listAppIds();
  const summaries: AppSummary[] = [];

  for (const id of ids) {
    try {
      const document = await readApp(id);
      summaries.push({
        bundleId: document.bundleId,
        name: document.name,
        ascAppId: document.ascAppId,
        productCount: document.products.length,
        territoryCount: Object.keys(document.pricing.coefficients).length,
        updatedAt: document.updatedAt,
      });
    } catch {
      // A malformed or half-migrated directory must not break the app switcher.
    }
  }
  return summaries;
}

export async function appExists(bundleId: string): Promise<boolean> {
  return fileExists(appFile(bundleId));
}

export async function readApp(bundleId: string): Promise<AppDocument> {
  return readValidated(appFile(bundleId), appDocumentSchema);
}

export async function readAppOrNull(bundleId: string): Promise<AppDocument | null> {
  try {
    return await readApp(bundleId);
  } catch (error) {
    if (error instanceof DocumentNotFoundError) return null;
    throw error;
  }
}

export async function writeApp(document: AppDocument): Promise<AppDocument> {
  const next = appDocumentSchema.parse({ ...document, updatedAt: new Date().toISOString() });
  await writeJsonFile(appFile(next.bundleId), next);
  return next;
}

export async function deleteApp(bundleId: string): Promise<void> {
  await fs.rm(appDir(bundleId), { recursive: true, force: true });
}

/**
 * Move an app to a new bundle id. App Store Connect never allows a bundle id to
 * change after the app exists, so this only ever fixes a typo made locally.
 */
export async function renameApp(from: string, to: string): Promise<AppDocument> {
  if (from === to) return readApp(from);
  if (await appExists(to)) throw new Error(`An app named ${to} already exists`);

  const document = await readApp(from);
  const next = appDocumentSchema.parse({
    ...document,
    bundleId: to,
    updatedAt: new Date().toISOString(),
  });

  await writeJsonFile(appFile(to), next);
  await fs.rm(appDir(from), { recursive: true, force: true });
  return next;
}

/** Directories still holding a 1.x `pricing.json` that has not been migrated. */
export async function findUnmigratedApps(): Promise<string[]> {
  const ids = await listDirectories(paths.apps);
  const pending: string[] = [];
  for (const id of ids) {
    const hasNew = await fileExists(appFile(id));
    const hasLegacy = await fileExists(path.join(appDir(id), "pricing.json"));
    if (!hasNew && hasLegacy) pending.push(id);
  }
  return pending;
}
