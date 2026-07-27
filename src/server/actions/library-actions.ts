"use server";

import { revalidatePath } from "next/cache";
import { presetSchema, slugSchema, templateSchema, type Preset, type Template } from "@/core/domain/schema";
import { composeCoefficients, fetchBigMacIndex, fetchFallbackTiers, fetchWorldBankPpp } from "@/core/sources/purchasing-power";
import { savePresetFromApp, saveTemplateFromApp } from "../services/app-service";
import { updateConfig } from "../repositories/config-repository";
import { deletePreset, readPreset, writePreset } from "../repositories/preset-repository";
import { deleteTemplate, readTemplate, writeTemplate } from "../repositories/template-repository";
import { refreshFxRates, refreshPricePoints } from "../repositories/cache-repository";
import { run, type ActionResult } from "./result";

/** Managing the shared libraries: pricing presets and catalog templates. */

function revalidateStudio(): void {
  revalidatePath("/", "layout");
}

/* -------------------------------------------------------------------------- */
/* Presets                                                                     */
/* -------------------------------------------------------------------------- */

export async function savePresetFromAppAction(input: {
  bundleId: string;
  slug: string;
  name: string;
  description?: string;
  overwrite?: boolean;
}): Promise<ActionResult<Preset>> {
  const result = await run(() => savePresetFromApp({ ...input, slug: slugSchema.parse(input.slug) }));
  if (result.ok) revalidateStudio();
  return result;
}

export async function deletePresetAction(slug: string): Promise<ActionResult<null>> {
  const result = await run(async () => {
    await deletePreset(slugSchema.parse(slug));
    return null;
  });
  if (result.ok) revalidateStudio();
  return result;
}

export async function setDefaultPresetAction(slug: string | null): Promise<ActionResult<null>> {
  const result = await run(async () => {
    await updateConfig({ defaultPresetSlug: slug });
    return null;
  });
  if (result.ok) revalidateStudio();
  return result;
}

export async function importPresetAction(formData: FormData): Promise<ActionResult<Preset>> {
  const result = await run(async () => {
    const file = formData.get("file");
    if (!(file instanceof File)) throw new Error("No file was submitted");
    const slugInput = String(formData.get("slug") ?? "").trim();
    const parsed = JSON.parse(await file.text()) as Record<string, unknown>;
    const slug = slugSchema.parse(
      slugInput || file.name.replace(/\.json$/i, "").replace(/[^a-z0-9._-]/gi, "-"),
    );
    return writePreset(presetSchema.parse({ ...parsed, slug }));
  });
  if (result.ok) revalidateStudio();
  return result;
}

export async function exportPresetAction(slug: string): Promise<ActionResult<Preset>> {
  return run(() => readPreset(slugSchema.parse(slug)));
}

/**
 * Rebuild a preset from public purchasing-power data. Sources are consulted in
 * order and every uncovered territory falls back to a flat coefficient, so the
 * result always spans the full catalog.
 */
export async function buildPresetFromSourcesAction(input: {
  slug: string;
  name: string;
  primary: "worldbank-ppp" | "big-mac";
}): Promise<ActionResult<Preset>> {
  const result = await run(async () => {
    const slug = slugSchema.parse(input.slug);
    const fallback = await fetchFallbackTiers();
    const worldBank = await fetchWorldBankPpp();
    const sources =
      input.primary === "big-mac"
        ? [await fetchBigMacIndex(), worldBank, fallback]
        : [worldBank, fallback];

    const { coefficients, coverage } = composeCoefficients(sources, fallback.defaultCoefficient);
    const describe = sources
      .map((source) => `${source.label}: ${coverage.bySource[source.id] ?? 0}`)
      .concat(`flat ${fallback.defaultCoefficient}: ${coverage.bySource.default ?? 0}`)
      .join(", ");

    return writePreset(
      presetSchema.parse({
        schemaVersion: 2,
        slug,
        name: input.name,
        description: `Built ${new Date().toISOString().slice(0, 10)} — ${describe}`,
        coefficients,
        origin: { kind: input.primary, generatedAt: new Date().toISOString() },
      }),
    );
  });
  if (result.ok) revalidateStudio();
  return result;
}

/* -------------------------------------------------------------------------- */
/* Templates                                                                   */
/* -------------------------------------------------------------------------- */

export async function saveTemplateFromAppAction(input: {
  bundleId: string;
  slug: string;
  name: string;
  description?: string;
  overwrite?: boolean;
}): Promise<ActionResult<Template>> {
  const result = await run(() => saveTemplateFromApp({ ...input, slug: slugSchema.parse(input.slug) }));
  if (result.ok) revalidateStudio();
  return result;
}


export async function deleteTemplateAction(slug: string): Promise<ActionResult<null>> {
  const result = await run(async () => {
    await deleteTemplate(slugSchema.parse(slug));
    return null;
  });
  if (result.ok) revalidateStudio();
  return result;
}

export async function importTemplateAction(formData: FormData): Promise<ActionResult<Template>> {
  const result = await run(async () => {
    const file = formData.get("file");
    if (!(file instanceof File)) throw new Error("No file was submitted");
    const slugInput = String(formData.get("slug") ?? "").trim();
    const parsed = JSON.parse(await file.text()) as Record<string, unknown>;
    const slug = slugSchema.parse(
      slugInput || file.name.replace(/\.json$/i, "").replace(/[^a-z0-9._-]/gi, "-"),
    );
    return writeTemplate(templateSchema.parse({ ...parsed, slug }));
  });
  if (result.ok) revalidateStudio();
  return result;
}

export async function exportTemplateAction(slug: string): Promise<ActionResult<Template>> {
  return run(() => readTemplate(slugSchema.parse(slug)));
}

/* -------------------------------------------------------------------------- */
/* Reference data                                                              */
/* -------------------------------------------------------------------------- */

export async function refreshFxAction(): Promise<ActionResult<{ date: string; currencies: number }>> {
  const result = await run(async () => {
    const rates = await refreshFxRates();
    return { date: rates.date, currencies: Object.keys(rates.rates).length };
  });
  if (result.ok) revalidateStudio();
  return result;
}

export async function refreshPricePointsAction(): Promise<
  ActionResult<{ currencies: number; points: number }>
> {
  const result = await run(async () => {
    const catalog = await refreshPricePoints();
    const points = Object.values(catalog.byCurrency).reduce((sum, list) => sum + list.length, 0);
    return { currencies: Object.keys(catalog.byCurrency).length, points };
  });
  if (result.ok) revalidateStudio();
  return result;
}
