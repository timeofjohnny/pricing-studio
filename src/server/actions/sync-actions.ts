"use server";

import { revalidatePath } from "next/cache";
import type { AscAppSummary } from "@/core/asc/pull";
import type { PushPlan } from "@/core/asc/contract";
import type { AppDocument } from "@/core/domain/schema";
import {
  createAppFromPull,
  listRemoteApps,
  planPush,
  previewPull,
  type PullPreview,
} from "../services/sync-service";
import { listSnapshots, type SnapshotSummary } from "../repositories/history-repository";
import { run, type ActionResult } from "./result";

/** App Store Connect operations invoked from the Sync screen. */

export async function listRemoteAppsAction(): Promise<ActionResult<AscAppSummary[]>> {
  return run(() => listRemoteApps());
}

export async function previewPullAction(input: {
  ascAppId: string;
  bundleId?: string;
}): Promise<ActionResult<PullPreview>> {
  return run(() => previewPull(input));
}

/**
 * Write a pulled document as a new app.
 *
 * Takes the document the preview returned: the alternative was pulling the
 * whole catalog from Apple a second time, which is both slow and a different
 * read than the one the user approved.
 */
export async function createAppFromPullAction(
  document: AppDocument,
): Promise<ActionResult<AppDocument>> {
  const result = await run(() => createAppFromPull(document));
  if (result.ok) revalidatePath("/", "layout");
  return result;
}

export async function planPushAction(bundleId: string): Promise<ActionResult<PushPlan>> {
  return run(() => planPush(bundleId));
}

export async function listSnapshotsAction(bundleId?: string): Promise<ActionResult<SnapshotSummary[]>> {
  return run(() => listSnapshots(bundleId));
}
