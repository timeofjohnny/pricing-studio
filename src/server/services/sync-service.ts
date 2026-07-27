import { hasCredentials } from "@/core/asc/credentials";
import { diffDocuments, mergeSnapshotIntoDocument, type DocumentDiff } from "@/core/asc/merge";
import { buildPushPlan, type PushPlan } from "@/core/asc/plan";
import {
  pushToAsc,
  type PushCategory,
  type PushEvent,
  type PushSummary,
} from "@/core/asc/push";
import { fetchAppSummary, listAscApps, pullFromAsc, type AscAppSummary } from "@/core/asc/pull";
import { appDocumentSchema, createEmptyApp, type AppDocument } from "@/core/domain/schema";
import { appExists, readApp, writeApp } from "../repositories/app-repository";
import { readAsset } from "../repositories/asset-repository";
import { updateConfig } from "../repositories/config-repository";
import { readPresetOrNull } from "../repositories/preset-repository";
import { readConfig } from "../repositories/config-repository";
import { loadPricingContext } from "./pricing-service";

/**
 * Talking to App Store Connect on behalf of the UI.
 *
 * Pull is always previewable: the diff is computed before anything is written,
 * so the user sees what will change. Push is planned the same way, then executed
 * with live progress.
 */

export interface PullPreview {
  /**
   * The merged document itself, so applying is not a second pull.
   *
   * Reading App Store Connect twice cost every product its prices, its
   * localizations, its offers and a nested request per promotional offer — and
   * the second read could return something other than what the diff described,
   * so the user approved one document and the workspace received another.
   */
  readonly document: AppDocument;
  readonly diff: DocumentDiff;
  readonly summary: {
    readonly products: number;
    readonly groups: number;
    readonly derivedCoefficients: number;
    readonly overridesKept: number;
    readonly createsApp: boolean;
    readonly targetBundleId: string;
  };
  readonly warnings: string[];
}

export function ascConfigured(): boolean {
  return hasCredentials();
}

export async function listRemoteApps(): Promise<AscAppSummary[]> {
  return listAscApps();
}

/**
 * Pull an app from App Store Connect. When `bundleId` is omitted the target is
 * derived from Apple's bundle id, creating a new local app if needed.
 */
async function buildPulledDocument(input: {
  ascAppId: string;
  bundleId?: string;
}): Promise<{ base: AppDocument; merged: AppDocument; createsApp: boolean; warnings: string[]; derivedCoefficients: number; overridesKept: number; productCount: number; groupCount: number }> {
  const pricing = await loadPricingContext();
  const [snapshot, remoteApp] = await Promise.all([
    pullFromAsc(input.ascAppId),
    fetchAppSummary(input.ascAppId),
  ]);

  const targetBundleId = input.bundleId ?? remoteApp.bundleId;
  if (!targetBundleId) throw new Error("App Store Connect did not report a bundle id for this app");

  const existing = await readApp(targetBundleId).catch(() => null);
  const createsApp = existing === null;

  let base: AppDocument;
  if (existing) {
    base = { ...existing, ascAppId: input.ascAppId, name: existing.name || remoteApp.name };
  } else {
    const config = await readConfig();
    const preset = config.defaultPresetSlug
      ? await readPresetOrNull(config.defaultPresetSlug)
      : null;
    base = createEmptyApp({
      bundleId: targetBundleId,
      ascAppId: input.ascAppId,
      name: remoteApp.name,
      coefficients: preset?.coefficients,
      source: preset?.name ?? null,
    });
  }

  const merged = mergeSnapshotIntoDocument(base, snapshot, { pricing, previous: base });

  return {
    base,
    merged: merged.document,
    createsApp,
    warnings: snapshot.warnings,
    derivedCoefficients: merged.derivedCoefficients,
    overridesKept: merged.overridesKept,
    productCount: snapshot.products.length,
    groupCount: snapshot.groups.length,
  };
}

export async function previewPull(input: {
  ascAppId: string;
  bundleId?: string;
}): Promise<PullPreview> {
  const result = await buildPulledDocument(input);
  return {
    document: result.merged,
    diff: diffDocuments(result.base, result.merged),
    summary: {
      products: result.productCount,
      groups: result.groupCount,
      derivedCoefficients: result.derivedCoefficients,
      overridesKept: result.overridesKept,
      createsApp: result.createsApp,
      targetBundleId: result.merged.bundleId,
    },
    warnings: result.warnings,
  };
}

/**
 * Write a pulled document as a new app.
 *
 * A pull into an app that already exists never comes here: that document goes
 * to the editor as unsaved changes and reaches disk only when the user saves.
 * A brand new app has nothing to review it against and no baseline to hold the
 * draft, so it is written and opened.
 *
 * The document is the one the preview described — the caller passes it back
 * rather than asking Apple a second time.
 */
export async function createAppFromPull(document: AppDocument): Promise<AppDocument> {
  const next = appDocumentSchema.parse(document);
  if (await appExists(next.bundleId)) {
    throw new Error(
      `${next.bundleId} already exists in this workspace — open it and pull into it instead`,
    );
  }
  const saved = await writeApp(next);
  await updateConfig({ activeAppId: saved.bundleId });
  return saved;
}

/* -------------------------------------------------------------------------- */
/* Push                                                                        */
/* -------------------------------------------------------------------------- */

export async function planPush(bundleId: string): Promise<PushPlan> {
  return buildPushPlan(await readApp(bundleId));
}

export async function runPush(input: {
  bundleId: string;
  skip?: readonly PushCategory[];
  report?: (event: PushEvent) => void;
  signal?: AbortSignal;
}): Promise<PushSummary> {
  const [document, pricing] = await Promise.all([readApp(input.bundleId), loadPricingContext()]);

  return pushToAsc({
    document,
    pricing,
    skip: new Set(input.skip ?? []),
    report: input.report,
    signal: input.signal,
    loadScreenshot: async (relativePath) => {
      const asset = await readAsset(relativePath);
      return asset ? { data: asset.data, fileName: asset.fileName } : null;
    },
  });
}
