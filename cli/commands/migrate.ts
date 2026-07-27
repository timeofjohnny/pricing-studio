import fs from "node:fs/promises";
import path from "node:path";
import { FxTable } from "@/core/pricing/fx";
import { PricePointTable } from "@/core/pricing/price-points";
import type { PricingContext } from "@/core/pricing/resolve";
import {
  migrateAppDocument,
  migratePreset,
  migrateTemplate,
} from "@/core/migration/from-v1";
import type {
  LegacyAppDocument,
  LegacyPreset,
  LegacyTemplate,
} from "@/core/migration/legacy-types";
import { fxRatesSchema, pricePointCatalogSchema } from "@/core/domain/schema";
import { writeApp } from "@/server/repositories/app-repository";
import { writePreset } from "@/server/repositories/preset-repository";
import { writeTemplate } from "@/server/repositories/template-repository";
import { updateConfig } from "@/server/repositories/config-repository";
import { writeJsonFile } from "@/server/workspace/json-store";
import { appDir, paths } from "@/server/workspace/paths";
import { dim, heading, info, parseFlags, success, warn } from "../output";

/**
 * Convert a 1.x workspace to the current layout.
 *
 * The substantive part is pricing. Version 1 wrote every computed per-country
 * price into the document, which made it impossible to tell a deliberate price
 * from a derived one — and changing a coefficient then had no effect. Here each
 * stored price is recomputed from base × coefficient × FX; only the ones that
 * genuinely differ survive as pinned prices.
 *
 * Nothing is deleted. Legacy files stay where they are until you remove them.
 */

interface LegacyPaths {
  apps: string;
  presets: string;
  templates: string;
  currentApp: string;
  defaultPreset: string;
  fxCache: string;
  tierCache: string;
  history: string;
  appicon: string;
}

function legacyPaths(root: string): LegacyPaths {
  return {
    apps: path.join(root, "apps"),
    presets: path.join(root, "presets"),
    templates: path.join(root, "templates"),
    currentApp: path.join(root, ".current-app"),
    defaultPreset: path.join(root, ".default-preset"),
    fxCache: path.join(root, ".pricing_cache_fx.json"),
    tierCache: path.join(root, ".pricing_cache_tiers.json"),
    history: path.join(root, ".pricing_history"),
    appicon: path.join(root, "appicon"),
  };
}

async function readJson<T>(filePath: string): Promise<T | null> {
  try {
    return JSON.parse(await fs.readFile(filePath, "utf8")) as T;
  } catch {
    return null;
  }
}

async function readText(filePath: string): Promise<string | null> {
  try {
    return (await fs.readFile(filePath, "utf8")).trim() || null;
  } catch {
    return null;
  }
}

/**
 * Reference data is migrated first: without it, the pass that separates pinned
 * prices from derived ones has no exchange rates to work with and would keep all
 * 175 stored prices as overrides.
 */
async function migrateCaches(legacy: LegacyPaths): Promise<PricingContext> {
  const legacyFx = await readJson<{ date?: string; rates?: Record<string, number> }>(legacy.fxCache);
  const legacyTiers = await readJson<Record<string, number[]>>(legacy.tierCache);

  let fx = new FxTable(
    fxRatesSchema.parse({
      fetchedAt: new Date(0).toISOString(),
      date: "unavailable",
      base: "EUR",
      rates: { EUR: 1, USD: 1 },
    }),
  );

  if (legacyFx?.rates && Object.keys(legacyFx.rates).length > 0) {
    // Date the cache by the snapshot it actually contains. Stamping "fetched
    // now" onto months-old rates would tell the staleness check they are fresh.
    const published = Date.parse(legacyFx.date ?? "");
    const rates = fxRatesSchema.parse({
      fetchedAt: new Date(Number.isFinite(published) ? published : 0).toISOString(),
      date: legacyFx.date ?? "migrated",
      base: "EUR",
      rates: legacyFx.rates,
    });
    await writeJsonFile(paths.fxCache, rates);
    fx = new FxTable(rates);
    success(`Exchange rates → ${path.relative(paths.root, paths.fxCache)}`);
  } else {
    warn("No exchange-rate cache found — run `npm run sync:fx` after migrating");
  }

  let pricePoints = new PricePointTable(null);
  if (legacyTiers && Object.keys(legacyTiers).length > 0) {
    const catalog = pricePointCatalogSchema.parse({
      fetchedAt: new Date().toISOString(),
      byCurrency: legacyTiers,
    });
    await writeJsonFile(paths.pricePointsCache, catalog);
    pricePoints = new PricePointTable(catalog);
    success(
      `Apple price points → ${path.relative(paths.root, paths.pricePointsCache)} (${Object.keys(legacyTiers).length} currencies)`,
    );
  } else {
    warn("No price-point cache found — run `npm run sync:price-points` after migrating");
  }

  return { fx, pricePoints };
}

async function migrateApps(legacy: LegacyPaths, pricing: PricingContext): Promise<number> {
  let migrated = 0;
  let directories: string[];
  try {
    directories = (await fs.readdir(legacy.apps, { withFileTypes: true }))
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name);
  } catch {
    return 0;
  }

  for (const bundleId of directories) {
    const legacyFile = path.join(legacy.apps, bundleId, "pricing.json");
    const document = await readJson<LegacyAppDocument>(legacyFile);
    if (!document) continue;

    const { document: converted, report } = migrateAppDocument(document, {
      bundleId: document.bundle_id || bundleId,
      pricing,
    });

    await writeApp(converted);
    migrated += 1;

    success(
      `${converted.bundleId}: ${report.products} products, ${report.groups} groups, ${report.coefficients} territories`,
    );
    console.log(
      dim(
        `    ${report.overridesKept} prices pinned, ${report.overridesDropped} recomputed from the coefficient`,
      ),
    );
    for (const warning of report.warnings) warn(`    ${warning}`);
  }

  return migrated;
}

async function migratePresets(legacy: LegacyPaths): Promise<number> {
  let migrated = 0;
  let files: string[];
  try {
    files = (await fs.readdir(legacy.presets)).filter((name) => name.endsWith(".json"));
  } catch {
    return 0;
  }

  for (const file of files) {
    const slug = file.slice(0, -".json".length);
    const raw = await readJson<LegacyPreset & { schemaVersion?: number }>(
      path.join(legacy.presets, file),
    );
    if (!raw || raw.schemaVersion) continue;

    const preset = migratePreset(raw, slug);
    await writePreset(preset);
    migrated += 1;
    success(`Preset ${preset.name}: ${Object.keys(preset.coefficients).length} territories`);
  }
  return migrated;
}

async function migrateTemplates(legacy: LegacyPaths): Promise<number> {
  let migrated = 0;
  let files: string[];
  try {
    files = (await fs.readdir(legacy.templates)).filter((name) => name.endsWith(".json"));
  } catch {
    return 0;
  }

  for (const file of files) {
    const slug = file.slice(0, -".json".length);
    const raw = await readJson<LegacyTemplate & { schemaVersion?: number }>(
      path.join(legacy.templates, file),
    );
    if (!raw || raw.schemaVersion) continue;

    const template = migrateTemplate(raw, slug);
    await writeTemplate(template);
    migrated += 1;
    success(`Template ${template.name}: ${template.products.length} products`);
  }
  return migrated;
}

/** Snapshots were one flat directory keyed by `<bundle>__<timestamp>.json`. */
async function migrateHistory(legacy: LegacyPaths, pricing: PricingContext): Promise<number> {
  let files: string[];
  try {
    files = (await fs.readdir(legacy.history)).filter((name) => name.endsWith(".json"));
  } catch {
    return 0;
  }

  let migrated = 0;
  for (const file of files) {
    const separator = file.indexOf("__");
    if (separator < 0) continue;
    const bundleId = file.slice(0, separator);
    const stamp = file.slice(separator + 2, -".json".length);

    const raw = await readJson<LegacyAppDocument>(path.join(legacy.history, file));
    if (!raw) continue;

    try {
      const { document } = migrateAppDocument(raw, { bundleId: raw.bundle_id || bundleId, pricing });
      await writeJsonFile(path.join(paths.history, bundleId, `${stamp}__migrated.json`), {
        takenAt: new Date(stamp.replace(/-/g, (match, offset: number) => (offset > 9 ? ":" : match))).toISOString(),
        reason: "migrated-from-1.x",
        document,
      });
      migrated += 1;
    } catch {
      // A snapshot that will not convert is not worth failing the migration for.
    }
  }
  return migrated;
}

async function migrateAssets(legacy: LegacyPaths): Promise<number> {
  let files: string[];
  try {
    files = (await fs.readdir(legacy.appicon)).filter((name) =>
      /\.(png|jpe?g)$/i.test(name),
    );
  } catch {
    return 0;
  }

  await fs.mkdir(paths.assets, { recursive: true });
  for (const file of files) {
    await fs.copyFile(path.join(legacy.appicon, file), path.join(paths.assets, file));
  }
  return files.length;
}

export async function migrateCommand(args: string[]): Promise<void> {
  const flags = parseFlags(args);
  const root = typeof flags.root === "string" ? path.resolve(flags.root) : paths.root;
  const legacy = legacyPaths(root);

  heading("Migrating workspace to the current format");
  info(`Workspace: ${root}`);

  const pricing = await migrateCaches(legacy);

  heading("Apps");
  const apps = await migrateApps(legacy, pricing);
  if (apps === 0) info("No 1.x apps found");

  heading("Presets");
  const presets = await migratePresets(legacy);
  if (presets === 0) info("No 1.x presets found");

  heading("Templates");
  const templates = await migrateTemplates(legacy);
  if (templates === 0) info("No 1.x templates found");

  heading("Snapshots and assets");
  const snapshots = await migrateHistory(legacy, pricing);
  info(`${snapshots} snapshots carried over`);
  const assets = await migrateAssets(legacy);
  info(`${assets} review screenshots copied to assets/`);

  const activeAppId = await readText(legacy.currentApp);
  const defaultPresetSlug = await readText(legacy.defaultPreset);
  await updateConfig({
    // `template:<slug>` was a 1.x mode for editing a template through the app
    // editor; there is no equivalent, so it is not carried over as an app.
    activeAppId: activeAppId && !activeAppId.startsWith("template:") ? activeAppId : null,
    defaultPresetSlug,
  });
  success(`Workspace settings → ${path.relative(root, paths.config)}`);

  heading("Done");
  console.log(
    `${apps} app(s), ${presets} preset(s), ${templates} template(s) converted.\n` +
      dim("Legacy files were left untouched. Once the studio looks right, you can delete\n") +
      dim("  apps/*/pricing.json, .current-app, .default-preset, .default-template,\n") +
      dim("  .pricing_cache_*.json, .pricing_history/ and appicon/.\n"),
  );

  const stale = (await Promise.all(
    (await fs.readdir(legacy.apps).catch(() => [])).map(async (bundleId) => {
      const hasLegacy = await fs
        .access(path.join(appDir(bundleId), "pricing.json"))
        .then(() => true)
        .catch(() => false);
      return hasLegacy ? bundleId : null;
    }),
  )).filter(Boolean);

  if (stale.length > 0) {
    info(`Legacy pricing.json still present in: ${stale.join(", ")}`);
  }
}
