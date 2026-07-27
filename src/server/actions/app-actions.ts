"use server";

import { revalidatePath } from "next/cache";
import { appDocumentSchema, bundleIdSchema, type AppDocument } from "@/core/domain/schema";
import {
  withPresetApplied,
  withTemplateApplied,
  createApp,
  deleteApp,
  readSnapshotDocument,
  saveApp,
  setActiveApp,
} from "../services/app-service";
import { saveScreenshot } from "../repositories/asset-repository";
import { run, type ActionResult } from "./result";

/** Mutations that change the active document — every studio page reflects them. */
function revalidateStudio(): void {
  revalidatePath("/", "layout");
}

export async function saveAppAction(input: {
  document: AppDocument;
  previousBundleId?: string;
}): Promise<ActionResult<AppDocument>> {
  const result = await run(async () => {
    const document = appDocumentSchema.parse(input.document);
    return saveApp({ document, previousBundleId: input.previousBundleId });
  });
  if (result.ok) revalidateStudio();
  return result;
}

export async function createAppAction(input: {
  bundleId: string;
  ascAppId?: string;
  name?: string;
  presetSlug?: string | null;
}): Promise<ActionResult<AppDocument>> {
  const result = await run(async () => {
    const bundleId = bundleIdSchema.parse(input.bundleId.trim());
    return createApp({ ...input, bundleId });
  });
  if (result.ok) revalidateStudio();
  return result;
}

export async function deleteAppAction(bundleId: string): Promise<ActionResult<string | null>> {
  const result = await run(() => deleteApp(bundleIdSchema.parse(bundleId)));
  if (result.ok) revalidateStudio();
  return result;
}

export async function setActiveAppAction(bundleId: string): Promise<ActionResult<null>> {
  const result = await run(async () => {
    await setActiveApp(bundleIdSchema.parse(bundleId));
    return null;
  });
  if (result.ok) revalidateStudio();
  return result;
}

/** Returns the document with the preset applied — unsaved, for review. */
export async function applyPresetAction(input: {
  bundleId: string;
  slug: string;
}): Promise<ActionResult<AppDocument>> {
  return run(() => withPresetApplied(input.bundleId, input.slug));
}

/** Returns the document with the template applied — unsaved, for review. */
export async function applyTemplateAction(input: {
  bundleId: string;
  slug: string;
}): Promise<ActionResult<AppDocument>> {
  return run(() => withTemplateApplied(input.bundleId, input.slug));
}

/**
 * Read a snapshot into the editor.
 *
 * Nothing is written: the document comes back as a proposal, shows up as unsaved
 * changes, and the user reviews the difference in the table before saving it —
 * the same path every other edit takes.
 */
export async function readSnapshotAction(input: {
  bundleId: string;
  snapshotId: string;
}): Promise<ActionResult<AppDocument>> {
  return run(() => readSnapshotDocument(input.bundleId, input.snapshotId));
}

export async function uploadScreenshotAction(
  formData: FormData,
): Promise<ActionResult<{ path: string }>> {
  return run(async () => {
    const file = formData.get("file");
    if (!(file instanceof File)) throw new Error("No file was submitted");
    const data = Buffer.from(await file.arrayBuffer());
    const stored = await saveScreenshot(file.name, data);
    return { path: stored.path };
  });
}
