import { loadStudioState } from "@/server/services/studio-service";
import { StudioProvider } from "@/features/studio/provider";
import { AppShell } from "@/components/studio/app-shell";
import { WorkspaceProvider } from "@/features/studio/workspace-context";

/**
 * Every studio screen shares one workspace read: the app list, the open
 * document, the libraries and the pricing reference tables.
 *
 * Rendered per request — the workspace is a set of files the user edits from
 * this UI, from the CLI and in their editor, so a cached snapshot would show
 * stale prices.
 */
export const dynamic = "force-dynamic";
export default async function StudioLayout({ children }: { children: React.ReactNode }) {
  const state = await loadStudioState();

  return (
    <WorkspaceProvider
      value={{
        apps: state.apps,
        presets: state.presets,
        templates: state.templates,
        config: state.config,
        notices: state.notices,
        ascConfigured: state.ascConfigured,
        unmigrated: state.unmigrated,
      }}
    >
      <StudioProvider document={state.activeApp} tables={state.pricing}>
        <AppShell>{children}</AppShell>
      </StudioProvider>
    </WorkspaceProvider>
  );
}
