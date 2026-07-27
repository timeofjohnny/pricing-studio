import { listApps } from "@/server/repositories/app-repository";
import { readConfig } from "@/server/repositories/config-repository";
import { listPresets } from "@/server/repositories/preset-repository";
import { listTemplates } from "@/server/repositories/template-repository";
import { dim, heading, info } from "../output";

/** `list` — what this workspace contains. */
export async function listCommand(): Promise<void> {
  const [config, apps, presets, templates] = await Promise.all([
    readConfig(),
    listApps(),
    listPresets(),
    listTemplates(),
  ]);

  heading("Apps");
  if (apps.length === 0) info("None yet");
  for (const app of apps) {
    const marker = app.bundleId === config.activeAppId ? "→" : " ";
    console.log(
      `${marker} ${app.bundleId.padEnd(36)} ${String(app.productCount).padStart(2)} products  ` +
        dim(`${app.territoryCount} territories${app.ascAppId ? ` · ASC ${app.ascAppId}` : ""}`),
    );
  }

  heading("Presets");
  if (presets.length === 0) info("None yet");
  for (const preset of presets) {
    const marker = preset.slug === config.defaultPresetSlug ? "★" : " ";
    console.log(
      `${marker} ${preset.slug.padEnd(24)} ${String(preset.territoryCount).padStart(3)} territories  ` +
        dim(`${preset.bandCount} bands`),
    );
  }

  heading("Templates");
  if (templates.length === 0) info("None yet");
  for (const template of templates) {
    console.log(
      `  ${template.slug.padEnd(24)} ${String(template.productCount).padStart(2)} products  ` +
        dim(`${template.groupCount} groups`),
    );
  }

  console.log("");
}
