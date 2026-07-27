"use client";

import { useCallback } from "react";
import { toast } from "sonner";
import { saveAppAction } from "@/server/actions/app-actions";
import { useChangeSummary, useStudio, useStudioActions } from "./provider";

/**
 * Saving the draft.
 *
 * The bundle id may have been edited, so the id the document was loaded under
 * travels with the request — that is what lets the server move the folder
 * instead of creating a second one.
 */
export function useSave() {
  const draft = useStudio((state) => state.draft);
  const loadedBundleId = useStudio((state) => state.loadedBundleId);
  const saving = useStudio((state) => state.saving);
  const summary = useChangeSummary();
  const { commit, setSaving } = useStudioActions();

  const save = useCallback(async () => {
    if (!draft || summary.total === 0) return false;
    setSaving(true);
    const result = await saveAppAction({
      document: draft,
      previousBundleId: loadedBundleId ?? draft.bundleId,
    });
    if (!result.ok) {
      setSaving(false);
      toast.error("Could not save", { description: result.error });
      return false;
    }
    commit(result.data);
    toast.success("Saved", {
      description: `${summary.total} change${summary.total === 1 ? "" : "s"} written to apps/${result.data.bundleId}/app.json`,
    });
    return true;
  }, [draft, loadedBundleId, summary.total, commit, setSaving]);

  return { save, saving, dirty: summary.total > 0, summary };
}
