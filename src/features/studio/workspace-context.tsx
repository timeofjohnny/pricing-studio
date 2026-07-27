"use client";

import { createContext, useContext } from "react";
import type { WorkspaceConfig } from "@/core/domain/schema";
import type { AppSummary } from "@/server/repositories/app-repository";
import type { PresetSummary } from "@/server/repositories/preset-repository";
import type { TemplateSummary } from "@/server/repositories/template-repository";

/**
 * Workspace-level data that surrounds the open document: which apps exist, the
 * shared libraries, and any warnings about reference data.
 */

export interface WorkspaceValue {
  readonly apps: AppSummary[];
  readonly presets: PresetSummary[];
  readonly templates: TemplateSummary[];
  readonly config: WorkspaceConfig;
  readonly notices: string[];
  readonly ascConfigured: boolean;
  readonly unmigrated: string[];
}

const WorkspaceContext = createContext<WorkspaceValue | null>(null);

export function WorkspaceProvider({
  value,
  children,
}: {
  value: WorkspaceValue;
  children: React.ReactNode;
}) {
  return <WorkspaceContext.Provider value={value}>{children}</WorkspaceContext.Provider>;
}

export function useWorkspace(): WorkspaceValue {
  const value = useContext(WorkspaceContext);
  if (!value) throw new Error("useWorkspace must be used inside <WorkspaceProvider>");
  return value;
}
