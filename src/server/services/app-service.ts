import {
  appDocumentSchema,
  createEmptyApp,
  presetSchema,
  templateSchema,
  type AppDocument,
  type Preset,
  type Template,
} from "@/core/domain/schema";
import { readSnapshot, takeSnapshot } from "../repositories/history-repository";
import {
  appExists,
  deleteApp as removeApp,
  listAppIds,
  readApp,
  renameApp,
  writeApp,
} from "../repositories/app-repository";
import { readConfig, updateConfig } from "../repositories/config-repository";
import { presetExists, readPreset, writePreset } from "../repositories/preset-repository";
import {
  expandTemplate,
  generalizeIds,
  readTemplate,
  templateExists,
  writeTemplate,
} from "../repositories/template-repository";

/**
 * Use cases for working with an app document.
 *
 * Everything that overwrites user data takes a snapshot first, so any action in
 * the UI is recoverable from the History screen.
 */

export class ConflictError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ConflictError";
  }
}

export async function saveApp(input: {
  document: AppDocument;
  /** Present when the user edited the bundle id in App settings. */
  previousBundleId?: string;
}): Promise<AppDocument> {
  const next = appDocumentSchema.parse(input.document);
  const previousBundleId = input.previousBundleId ?? next.bundleId;

  const existing = await readApp(previousBundleId).catch(() => null);
  if (existing) await takeSnapshot(existing, "save");

  if (previousBundleId !== next.bundleId) {
    if (await appExists(next.bundleId)) {
      throw new ConflictError(`An app named ${next.bundleId} already exists`);
    }
    await renameApp(previousBundleId, next.bundleId);
    const config = await readConfig();
    if (config.activeAppId === previousBundleId) {
      await updateConfig({ activeAppId: next.bundleId });
    }
  }

  return writeApp(next);
}

export async function createApp(input: {
  bundleId: string;
  ascAppId?: string;
  name?: string;
  presetSlug?: string | null;
}): Promise<AppDocument> {
  if (await appExists(input.bundleId)) {
    throw new ConflictError(`An app named ${input.bundleId} already exists`);
  }

  const config = await readConfig();
  const slug = input.presetSlug ?? config.defaultPresetSlug;
  const preset = slug && (await presetExists(slug)) ? await readPreset(slug) : null;

  const document = createEmptyApp({
    bundleId: input.bundleId,
    ascAppId: input.ascAppId,
    name: input.name,
    coefficients: preset?.coefficients,
    source: preset?.name ?? null,
  });

  const saved = await writeApp(document);
  await updateConfig({ activeAppId: saved.bundleId });
  return saved;
}

export async function deleteApp(bundleId: string): Promise<string | null> {
  const existing = await readApp(bundleId).catch(() => null);
  if (existing) await takeSnapshot(existing, "delete-app");
  await removeApp(bundleId);

  const config = await readConfig();
  if (config.activeAppId !== bundleId) return config.activeAppId;

  const remaining = await listAppIds();
  const next = remaining[0] ?? null;
  await updateConfig({ activeAppId: next });
  return next;
}

export async function setActiveApp(bundleId: string | null): Promise<void> {
  await updateConfig({ activeAppId: bundleId });
}

/* -------------------------------------------------------------------------- */
/* Presets                                                                     */
/* -------------------------------------------------------------------------- */

/**
 * Apply a preset to the open app — in memory.
 *
 * Nothing is written: the result goes back to the editor as unsaved changes, so
 * 175 coefficients are never replaced on disk by a single click. Saving is what
 * commits it, and saving is what snapshots.
 */
export async function withPresetApplied(bundleId: string, slug: string): Promise<AppDocument> {
  const [document, preset] = await Promise.all([readApp(bundleId), readPreset(slug)]);

  return appDocumentSchema.parse({
    ...document,
    pricing: {
      source: preset.name,
      appliedAt: new Date().toISOString().slice(0, 10),
      coefficients: preset.coefficients,
    },
    // Coefficients are now authoritative; manual per-territory prices set under
    // the previous preset would silently override it everywhere they existed.
    products: document.products.map((product) => ({
      ...product,
      priceOverrides: {},
      promotionalOffers: product.promotionalOffers?.map((offer) => ({
        ...offer,
        priceOverrides: {},
      })),
    })),
  });
}

export async function savePresetFromApp(input: {
  bundleId: string;
  slug: string;
  name: string;
  description?: string;
  overwrite?: boolean;
}): Promise<Preset> {
  if (!input.overwrite && (await presetExists(input.slug))) {
    throw new ConflictError(`A preset named ${input.slug} already exists`);
  }
  const document = await readApp(input.bundleId);

  return writePreset(
    presetSchema.parse({
      schemaVersion: 2,
      slug: input.slug,
      name: input.name,
      description:
        input.description ||
        `Captured from ${document.bundleId} on ${new Date().toISOString().slice(0, 10)}`,
      coefficients: document.pricing.coefficients,
      origin: { kind: "snapshot", generatedAt: new Date().toISOString() },
    }),
  );
}

/* -------------------------------------------------------------------------- */
/* Templates                                                                   */
/* -------------------------------------------------------------------------- */

/** Apply a template in memory; the editor decides whether it reaches disk. */
export async function withTemplateApplied(bundleId: string, slug: string): Promise<AppDocument> {
  const [document, template] = await Promise.all([readApp(bundleId), readTemplate(slug)]);
  const { products, subscriptionGroups } = expandTemplate(template, document.bundleId);
  return appDocumentSchema.parse({ ...document, products, subscriptionGroups });
}

export async function saveTemplateFromApp(input: {
  bundleId: string;
  slug: string;
  name: string;
  description?: string;
  overwrite?: boolean;
}): Promise<Template> {
  if (!input.overwrite && (await templateExists(input.slug))) {
    throw new ConflictError(`A template named ${input.slug} already exists`);
  }
  const document = await readApp(input.bundleId);

  return writeTemplate(
    templateSchema.parse({
      schemaVersion: 2,
      slug: input.slug,
      name: input.name,
      description:
        input.description ||
        `Captured from ${document.bundleId} on ${new Date().toISOString().slice(0, 10)}`,
      // Strip pricing and Apple ids so the template applies cleanly elsewhere.
      products: document.products.map((product) =>
        generalizeIds({ ...product, priceOverrides: {} }, document.bundleId),
      ),
      subscriptionGroups: document.subscriptionGroups.map((group) =>
        generalizeIds({ ...group, appleId: undefined }, document.bundleId),
      ),
    }),
  );
}


/* -------------------------------------------------------------------------- */
/* History                                                                     */
/* -------------------------------------------------------------------------- */

/**
 * Load an old snapshot for review. Restoring is then an ordinary save, which
 * means it is previewed, counted in the change summary, and itself snapshotted.
 */
export async function readSnapshotDocument(
  bundleId: string,
  snapshotId: string,
): Promise<AppDocument> {
  return readSnapshot(bundleId, snapshotId);
}
