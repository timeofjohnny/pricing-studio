import fs from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import { appDocumentSchema, type AppDocument } from "@/core/domain/schema";
import { listDirectories, readValidated, writeJsonFile } from "../workspace/json-store";
import { historyDir, paths } from "../workspace/paths";

/**
 * Snapshots taken before anything destructive: saving, applying a preset or
 * template, pulling from App Store Connect, restoring an older snapshot.
 *
 * Snapshots are per app and capped, so a long editing session cannot fill the
 * disk while still covering "I broke it five minutes ago".
 */

const MAX_SNAPSHOTS_PER_APP = 40;

export interface SnapshotSummary {
  readonly id: string;
  readonly bundleId: string;
  readonly takenAt: string;
  readonly reason: string;
  readonly productCount: number;
}

interface SnapshotEnvelope {
  readonly takenAt: string;
  readonly reason: string;
  readonly document: unknown;
}

function snapshotId(takenAt: string, reason: string): string {
  // Milliseconds are part of the id. Truncating to the second meant two saves
  // inside the same second produced the same name, and the second one silently
  // overwrote the first — losing exactly the snapshot a rapid edit needs.
  const stamp = takenAt.replace(/[:.]/g, "-").replace(/Z$/, "");
  const slug = reason.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "snapshot";
  return `${stamp}__${slug}`;
}

export async function takeSnapshot(document: AppDocument, reason: string): Promise<string> {
  const takenAt = new Date().toISOString();
  const directory = historyDir(document.bundleId);
  const base = snapshotId(takenAt, reason);

  // Two snapshots can still land on the same millisecond. Overwriting one is
  // never acceptable here, so the name gains a counter instead.
  let id = base;
  for (let attempt = 2; await snapshotExists(directory, id); attempt += 1) {
    id = `${base}-${attempt}`;
  }

  const envelope: SnapshotEnvelope = { takenAt, reason, document };
  await writeJsonFile(path.join(directory, `${id}.json`), envelope);
  await pruneSnapshots(document.bundleId);
  return id;
}

async function snapshotExists(directory: string, id: string): Promise<boolean> {
  try {
    await fs.access(path.join(directory, `${id}.json`));
    return true;
  } catch {
    return false;
  }
}

async function pruneSnapshots(bundleId: string): Promise<void> {
  const directory = historyDir(bundleId);
  let entries: string[];
  try {
    entries = (await fs.readdir(directory)).filter((name) => name.endsWith(".json")).sort();
  } catch {
    return;
  }
  while (entries.length > MAX_SNAPSHOTS_PER_APP) {
    const oldest = entries.shift();
    if (oldest) await fs.rm(path.join(directory, oldest), { force: true });
  }
}

export async function listSnapshots(bundleId?: string): Promise<SnapshotSummary[]> {
  const bundles = bundleId ? [bundleId] : await listDirectories(paths.history);
  const summaries: SnapshotSummary[] = [];

  for (const bundle of bundles) {
    const directory = historyDir(bundle);
    let entries: string[];
    try {
      entries = (await fs.readdir(directory)).filter((name) => name.endsWith(".json"));
    } catch {
      continue;
    }

    for (const entry of entries) {
      try {
        const raw = JSON.parse(await fs.readFile(path.join(directory, entry), "utf8")) as SnapshotEnvelope;
        const document = raw.document as { products?: unknown[] } | undefined;
        summaries.push({
          id: entry.slice(0, -".json".length),
          bundleId: bundle,
          takenAt: raw.takenAt,
          reason: raw.reason,
          productCount: Array.isArray(document?.products) ? document.products.length : 0,
        });
      } catch {
        // Ignore corrupt snapshots.
      }
    }
  }

  return summaries.sort((a, b) => b.takenAt.localeCompare(a.takenAt));
}

export async function readSnapshot(bundleId: string, id: string): Promise<AppDocument> {
  if (!/^[A-Za-z0-9._-]+$/.test(id)) throw new Error("invalid snapshot id");
  const filePath = path.join(historyDir(bundleId), `${id}.json`);
  // The envelope shape is stable; the document inside is validated separately so
  // a snapshot written by an older schema fails with a useful message.
  const envelope = await readValidated(
    filePath,
    z.object({ takenAt: z.string(), reason: z.string(), document: z.unknown() }),
  );

  return appDocumentSchema.parse(envelope.document);
}
