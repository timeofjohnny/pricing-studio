"use client";

import { useEffect, useState } from "react";
import { Loader2, Save, Undo2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { useChangeSummary, useStudioActions } from "@/features/studio/provider";
import { useSave } from "@/features/studio/use-save";
import { ConfirmDialog } from "./confirm-dialog";

/** Human-readable breakdown of what is waiting to be written. */
function describe(summary: ReturnType<typeof useChangeSummary>): string[] {
  const parts: string[] = [];
  const add = (count: number, singular: string, plural = `${singular}s`) => {
    if (count > 0) parts.push(`${count} ${count === 1 ? singular : plural}`);
  };
  add(summary.coefficients, "coefficient");
  add(summary.priceOverrides, "manual price");
  add(summary.products, "product change", "product changes");
  add(summary.groups, "group change", "group changes");
  add(summary.introOffers, "offer change", "offer changes");
  add(summary.appSettings, "app setting", "app settings");
  return parts;
}

export function SaveBar() {
  const { save, saving, dirty, summary } = useSave();
  const { discard } = useStudioActions();
  const [confirmDiscard, setConfirmDiscard] = useState(false);

  // ⌘S is the reflex for anyone who has ever edited a file.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "s") {
        event.preventDefault();
        void save();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [save]);

  if (!dirty) {
    return <span className="px-1 text-xs text-muted-foreground">All changes saved</span>;
  }

  const parts = describe(summary);

  return (
    <>
      <div className="flex items-center gap-2">
        <Tooltip>
          <TooltipTrigger asChild>
            <span className="cursor-default rounded-md bg-warning/15 px-2 py-1 text-xs font-medium text-warning-foreground ring-1 ring-warning/40 dark:text-warning">
              {summary.total} unsaved
            </span>
          </TooltipTrigger>
          <TooltipContent side="bottom" className="max-w-72">
            {parts.join(" · ")}
          </TooltipContent>
        </Tooltip>

        <Button
          variant="ghost"
          size="sm"
          className="h-8"
          onClick={() => setConfirmDiscard(true)}
          disabled={saving}
        >
          <Undo2 className="size-3.5" />
          Discard
        </Button>

        <Button size="sm" className="h-8" onClick={() => void save()} disabled={saving}>
          {saving ? <Loader2 className="size-3.5 animate-spin" /> : <Save className="size-3.5" />}
          Save
        </Button>
      </div>

      <ConfirmDialog
        open={confirmDiscard}
        onOpenChange={setConfirmDiscard}
        title="Discard all changes?"
        description={`${parts.join(", ")} will be reverted to the last saved state.`}
        confirmLabel="Discard"
        destructive
        onConfirm={() => {
          discard();
          setConfirmDiscard(false);
        }}
      />
    </>
  );
}
