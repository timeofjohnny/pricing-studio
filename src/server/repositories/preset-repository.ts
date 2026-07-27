import fs from "node:fs/promises";
import { presetSchema, type Preset } from "@/core/domain/schema";
import { TERRITORIES } from "@/core/domain/territory";
import {
  DocumentNotFoundError,
  fileExists,
  listJsonSlugs,
  readValidated,
  writeJsonFile,
} from "../workspace/json-store";
import { paths, presetFile } from "../workspace/paths";

/** Reusable coefficient sets, stored one JSON file per preset. */

export interface PresetSummary {
  readonly slug: string;
  readonly name: string;
  readonly description: string;
  readonly territoryCount: number;
  /** Distinct coefficient values — how coarse or fine the pricing ladder is. */
  readonly bandCount: number;
  readonly coverage: number;
  /** Set when the preset was generated from a public dataset, so it can be rebuilt. */
  readonly origin: { kind: string; generatedAt: string } | null;
}

export async function listPresets(): Promise<PresetSummary[]> {
  const slugs = await listJsonSlugs(paths.presets);
  const summaries: PresetSummary[] = [];

  for (const slug of slugs) {
    try {
      const preset = await readPreset(slug);
      const values = Object.values(preset.coefficients);
      summaries.push({
        slug: preset.slug,
        name: preset.name,
        description: preset.description,
        territoryCount: values.length,
        bandCount: new Set(values).size,
        coverage: Math.round((values.length / TERRITORIES.length) * 100),
        origin: preset.origin ?? null,
      });
    } catch {
      // Skip unreadable presets rather than failing the whole list.
    }
  }
  return summaries;
}

export async function readPreset(slug: string): Promise<Preset> {
  return readValidated(presetFile(slug), presetSchema);
}

export async function readPresetOrNull(slug: string): Promise<Preset | null> {
  try {
    return await readPreset(slug);
  } catch (error) {
    if (error instanceof DocumentNotFoundError) return null;
    throw error;
  }
}

export async function writePreset(preset: Preset): Promise<Preset> {
  const next = presetSchema.parse(preset);
  await writeJsonFile(presetFile(next.slug), next);
  return next;
}

export async function presetExists(slug: string): Promise<boolean> {
  return fileExists(presetFile(slug));
}

export async function deletePreset(slug: string): Promise<void> {
  await fs.rm(presetFile(slug), { force: true });
}
