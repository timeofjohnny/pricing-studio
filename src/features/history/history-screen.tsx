"use client";

import { useEffect, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { History, Loader2, RotateCcw } from "lucide-react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/studio/confirm-dialog";
import { EmptyAppState, PageHeader } from "@/components/studio/page-header";
import type { SnapshotSummary } from "@/server/repositories/history-repository";
import { readSnapshotAction } from "@/server/actions/app-actions";
import { listSnapshotsAction } from "@/server/actions/sync-actions";
import { useStudio, useStudioActions } from "@/features/studio/provider";

/**
 * Snapshots taken before every destructive action. The reason each one was taken
 * is stored with it, which is what makes the list readable a week later.
 */

/**
 * Snapshots are taken at the two moments that overwrite a document: a save and a
 * delete. Everything else — presets, templates, pulls, restores — now goes
 * through the editor, so it is already reversible with Discard.
 */
const REASON_LABELS: Record<string, string> = {
  save: "Before saving",
  "delete-app": "Before deleting the app",
  "migrated-from-1.x": "Migrated from the old format",
};

function describeReason(reason: string): string {
  return REASON_LABELS[reason] ?? reason;
}

export function HistoryScreen() {
  const draft = useStudio((state) => state.draft);
  const { proposeDraft } = useStudioActions();
  const router = useRouter();
  const [snapshots, setSnapshots] = useState<SnapshotSummary[] | null>(null);
  const [pendingRestore, setPendingRestore] = useState<SnapshotSummary | null>(null);
  const [isPending, startTransition] = useTransition();

  const bundleId = draft?.bundleId;

  useEffect(() => {
    if (!bundleId) return;
    let cancelled = false;
    void listSnapshotsAction(bundleId).then((result) => {
      if (cancelled) return;
      if (result.ok) setSnapshots(result.data);
      else toast.error("Could not read history", { description: result.error });
    });
    return () => {
      cancelled = true;
    };
  }, [bundleId]);

  if (!draft) {
    return <EmptyAppState message="Open an app to see its snapshot history." />;
  }

  return (
    <div className="pb-16">
      <PageHeader
        title="History"
        description={`Snapshots of ${draft.bundleId}, taken automatically before anything overwrites it. Opening one loads it into the editor for review — nothing is written until you save.`}
      />

      <div className="px-6">
        {snapshots === null ? (
          <div className="flex items-center gap-2 px-1 py-8 text-sm text-muted-foreground">
            <Loader2 className="size-4 animate-spin" />
            Reading snapshots…
          </div>
        ) : snapshots.length === 0 ? (
          <div className="rounded-lg border border-dashed px-6 py-12 text-center">
            <History className="mx-auto size-5 text-muted-foreground" />
            <h3 className="mt-2 text-sm font-medium">No snapshots yet</h3>
            <p className="mx-auto mt-1 max-w-md text-sm text-muted-foreground">
              The first save of this app will create one.
            </p>
          </div>
        ) : (
          <div className="divide-y rounded-lg border">
            {snapshots.map((snapshot) => (
              <div key={snapshot.id} className="flex flex-wrap items-center gap-3 px-4 py-2.5">
                <time
                  className="w-44 shrink-0 font-mono text-xs tabular text-muted-foreground"
                  dateTime={snapshot.takenAt}
                >
                  {new Date(snapshot.takenAt).toLocaleString()}
                </time>
                <span className="min-w-0 flex-1 truncate text-sm">
                  {describeReason(snapshot.reason)}
                </span>
                <Badge variant="secondary" className="text-[10px] tabular">
                  {snapshot.productCount} product{snapshot.productCount === 1 ? "" : "s"}
                </Badge>
                <Button
                  variant="ghost"
                  size="sm"
                  className="h-7 text-xs"
                  disabled={isPending}
                  onClick={() => setPendingRestore(snapshot)}
                >
                  <RotateCcw className="size-3.5" />
                  Open
                </Button>
              </div>
            ))}
          </div>
        )}
      </div>

      <ConfirmDialog
        open={pendingRestore !== null}
        onOpenChange={(open) => !open && setPendingRestore(null)}
        title="Load this snapshot into the editor?"
        description={
          pendingRestore
            ? `Nothing is written yet — the snapshot from ${new Date(pendingRestore.takenAt).toLocaleString()} opens as unsaved changes so you can look through the table and decide. Discard if it is not what you wanted.`
            : ""
        }
        confirmLabel="Load into editor"
        onConfirm={() => {
          const snapshot = pendingRestore;
          setPendingRestore(null);
          if (!snapshot) return;
          startTransition(async () => {
            const result = await readSnapshotAction({
              bundleId: snapshot.bundleId,
              snapshotId: snapshot.id,
            });
            if (!result.ok) {
              toast.error("Could not read the snapshot", { description: result.error });
              return;
            }
            // A snapshot taken before the app was renamed carries the old bundle
            // id. Restoring content into the open app is what "Open" means here,
            // so the id of the app being restored into wins.
            proposeDraft({ ...result.data, bundleId: draft.bundleId });
            toast.success("Snapshot loaded as unsaved changes", {
              description: "Review it on the Pricing screen, then save or discard.",
            });
            router.push("/pricing");
          });
        }}
      />
    </div>
  );
}
