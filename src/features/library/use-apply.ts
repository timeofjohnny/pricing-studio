"use client";

import { useCallback, useState, useTransition } from "react";
import { toast } from "sonner";
import { applyPresetAction, applyTemplateAction } from "@/server/actions/app-actions";
import { useChangeSummary, useStudio, useStudioActions } from "@/features/studio/provider";

/**
 * Applying a preset or a template.
 *
 * Neither touches disk: the server returns the document as it would be, and it
 * lands in the editor as unsaved changes. The user then sees the effect across
 * the whole table and either saves or discards — which is why applying is safe
 * to reach from a menu, and why a mistaken click costs nothing.
 */

interface ApplyController {
  /** Request an apply; opens the confirmation when there are unsaved changes. */
  request: (slug: string) => void;
  /** Slug awaiting confirmation, or null. */
  pending: string | null;
  cancel: () => void;
  confirm: () => void;
  isPending: boolean;
  /** Unsaved edits that a confirmed apply would discard. */
  unsavedCount: number;
}

function useApplyController(
  perform: (bundleId: string, slug: string) => Promise<void>,
  alwaysConfirm: boolean,
): ApplyController {
  const draft = useStudio((state) => state.draft);
  const changes = useChangeSummary();
  const [pending, setPending] = useState<string | null>(null);
  const [isPending, startTransition] = useTransition();

  const run = useCallback(
    (slug: string) => {
      if (!draft) return;
      const bundleId = draft.bundleId;
      startTransition(async () => {
        await perform(bundleId, slug);
      });
    },
    [draft, perform],
  );

  return {
    request: (slug) => {
      if (alwaysConfirm || changes.total > 0) setPending(slug);
      else run(slug);
    },
    pending,
    cancel: () => setPending(null),
    confirm: () => {
      const slug = pending;
      setPending(null);
      if (slug) run(slug);
    },
    isPending,
    unsavedCount: changes.total,
  };
}

export function useApplyPreset(): ApplyController {
  const { proposeDraft } = useStudioActions();
  return useApplyController(async (bundleId, slug) => {
    const result = await applyPresetAction({ bundleId, slug });
    if (!result.ok) {
      toast.error("Could not apply the preset", { description: result.error });
      return;
    }
    proposeDraft(result.data);
    toast.success("Preset applied to the editor", {
      description: `${Object.keys(result.data.pricing.coefficients).length} territories repriced — save to keep it, discard to undo`,
    });
  }, false);
}

export function useApplyTemplate(): ApplyController {
  const { proposeDraft } = useStudioActions();
  return useApplyController(async (bundleId, slug) => {
    const result = await applyTemplateAction({ bundleId, slug });
    if (!result.ok) {
      toast.error("Could not apply the template", { description: result.error });
      return;
    }
    proposeDraft(result.data);
    toast.success("Template applied to the editor", {
      description: `${result.data.products.length} products, ${result.data.subscriptionGroups.length} groups — save to keep it, discard to undo`,
    });
  }, false);
}

export function describeDiscard(unsavedCount: number): string {
  if (unsavedCount === 0) return "";
  return `, discarding ${unsavedCount} unsaved change${unsavedCount === 1 ? "" : "s"}`;
}
