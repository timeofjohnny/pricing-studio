import type { AppDocument, WorkspaceConfig } from "@/core/domain/schema";
import { ascConfigured } from "./sync-service";
import { listApps, findUnmigratedApps, readAppOrNull, type AppSummary } from "../repositories/app-repository";
import { readConfig, updateConfig } from "../repositories/config-repository";
import { listPresets, type PresetSummary } from "../repositories/preset-repository";
import { listTemplates, type TemplateSummary } from "../repositories/template-repository";
import { loadPricingSnapshot, type PricingSnapshot } from "./pricing-service";

/**
 * One read that assembles everything a studio page needs, so a navigation never
 * fires a waterfall of independent loads.
 */

export interface StudioState {
  readonly config: WorkspaceConfig;
  readonly apps: AppSummary[];
  readonly activeApp: AppDocument | null;
  readonly presets: PresetSummary[];
  readonly templates: TemplateSummary[];
  readonly pricing: PricingSnapshot["tables"];
  readonly notices: string[];
  readonly ascConfigured: boolean;
  /** 1.x app directories that still need `npm run migrate`. */
  readonly unmigrated: string[];
}

/**
 * Resolve which app to show: the configured one, or the first available. The
 * choice is written back so the rest of the session — and the CLI — agree.
 */
async function resolveActiveApp(
  config: WorkspaceConfig,
  apps: AppSummary[],
): Promise<{ document: AppDocument | null; config: WorkspaceConfig }> {
  if (config.activeAppId) {
    const document = await readAppOrNull(config.activeAppId);
    if (document) return { document, config };
  }

  const fallback = apps[0];
  if (!fallback) {
    return config.activeAppId === null
      ? { document: null, config }
      : { document: null, config: await updateConfig({ activeAppId: null }) };
  }

  const document = await readAppOrNull(fallback.bundleId);
  return { document, config: await updateConfig({ activeAppId: fallback.bundleId }) };
}

export async function loadStudioState(): Promise<StudioState> {
  const [config, apps, presets, templates, pricing, unmigrated] = await Promise.all([
    readConfig(),
    listApps(),
    listPresets(),
    listTemplates(),
    loadPricingSnapshot(),
    findUnmigratedApps(),
  ]);

  const active = await resolveActiveApp(config, apps);

  return {
    config: active.config,
    apps,
    activeApp: active.document,
    presets,
    templates,
    pricing: pricing.tables,
    notices: pricing.notices,
    ascConfigured: ascConfigured(),
    unmigrated,
  };
}
