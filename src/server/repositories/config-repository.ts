import { workspaceConfigSchema, type WorkspaceConfig } from "@/core/domain/schema";
import { readValidatedOrNull, writeJsonFile } from "../workspace/json-store";
import { paths } from "../workspace/paths";

/** Workspace-level preferences: which app is open, which preset is the default. */

const DEFAULTS: WorkspaceConfig = {
  activeAppId: null,
  defaultPresetSlug: null,
};

export async function readConfig(): Promise<WorkspaceConfig> {
  const stored = await readValidatedOrNull(paths.config, workspaceConfigSchema);
  return stored ?? { ...DEFAULTS };
}

export async function updateConfig(patch: Partial<WorkspaceConfig>): Promise<WorkspaceConfig> {
  const next = workspaceConfigSchema.parse({ ...(await readConfig()), ...patch });
  await writeJsonFile(paths.config, next);
  return next;
}
