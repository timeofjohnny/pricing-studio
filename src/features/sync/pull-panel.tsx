"use client";

import { useEffect, useState, useTransition } from "react";
import { Loader2, RefreshCw } from "lucide-react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Separator } from "@/components/ui/separator";
import { ConfirmDialog } from "@/components/studio/confirm-dialog";
import type { AscAppSummary } from "@/core/asc/pull";
import type { PullPreview } from "@/server/services/sync-service";
import {
  createAppFromPullAction,
  listRemoteAppsAction,
  previewPullAction,
} from "@/server/actions/sync-actions";
import { useChangeSummary, useStudio, useStudioActions } from "@/features/studio/provider";

/**
 * Pulling from App Store Connect.
 *
 * Always previewed first: the diff is computed against a merge that has already
 * happened in memory, so what the user approves is exactly what gets written.
 */
export function PullPanel({ configured }: { configured: boolean }) {
  const draft = useStudio((state) => state.draft);
  const changes = useChangeSummary();
  const { proposeDraft } = useStudioActions();

  const [apps, setApps] = useState<AscAppSummary[] | null>(null);
  const [selectedAppId, setSelectedAppId] = useState(draft?.ascAppId ?? "");
  const [preview, setPreview] = useState<PullPreview | null>(null);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [isPending, startTransition] = useTransition();

  const loadApps = () => {
    startTransition(async () => {
      const result = await listRemoteAppsAction();
      if (!result.ok) {
        toast.error("Could not reach App Store Connect", { description: result.error });
        return;
      }
      setApps(result.data);
      if (!selectedAppId && draft?.ascAppId) setSelectedAppId(draft.ascAppId);
    });
  };

  // The dialog exists to pull an app, so the list it needs arrives with it
  // rather than behind a button that only ever gets pressed once.
  useEffect(() => {
    loadApps();
    // Mount only: re-running would fight the user's selection.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const runPreview = () => {
    if (!selectedAppId) {
      toast.error("Pick an app first");
      return;
    }
    startTransition(async () => {
      const result = await previewPullAction({ ascAppId: selectedAppId });
      if (!result.ok) {
        toast.error("Preview failed", { description: result.error });
        return;
      }
      setPreview(result.data);
    });
  };

  // A pull that lands on an app other than the open one has nowhere to go: the
  // editor holds a single draft, measured against a single baseline. Merging it
  // into the open document would file one app's catalog under the other's name.
  const targetsAnotherApp =
    preview !== null &&
    !preview.summary.createsApp &&
    draft !== null &&
    preview.summary.targetBundleId !== draft.bundleId;

  // Applying uses the document the preview already produced. Pulling a second
  // time would re-read the whole catalog from Apple and could return something
  // other than what the diff above describes.
  const apply = () => {
    if (!preview) return;
    const { document } = preview;

    if (!preview.summary.createsApp) {
      if (document.bundleId !== draft?.bundleId) {
        toast.error(`This pull belongs to ${document.bundleId}`, {
          description: "Open that app first — a pull cannot be reviewed against another app.",
        });
        return;
      }
      setPreview(null);
      proposeDraft(document);
      toast.success(`Pulled ${document.bundleId}`, {
        description: "Loaded as unsaved changes — review the table, then save or discard",
      });
      return;
    }

    startTransition(async () => {
      const result = await createAppFromPullAction(document);
      if (!result.ok) {
        toast.error("Pull failed", { description: result.error });
        return;
      }
      setPreview(null);
      toast.success(`Created ${result.data.bundleId}`, {
        description: `${result.data.products.length} products · ${Object.keys(result.data.pricing.coefficients).length} territories`,
      });
    });
  };

  return (
    <>
      <div className="space-y-4">
        {!configured ? (
          <p className="rounded-md border border-dashed px-3 py-6 text-center text-sm text-muted-foreground">
            App Store Connect credentials are not configured. Add them in Settings first.
          </p>
        ) : (
          <>
            <div className="flex flex-wrap items-end gap-2">
              <div className="min-w-64 flex-1">
                <Select
                  value={selectedAppId}
                  onValueChange={setSelectedAppId}
                  disabled={!apps || apps.length === 0}
                >
                  <SelectTrigger className="w-full">
                    <SelectValue
                      placeholder={apps ? "Choose an app" : "Loading your apps…"}
                    />
                  </SelectTrigger>
                  <SelectContent>
                    {(apps ?? []).map((app) => (
                      <SelectItem key={app.appId} value={app.appId}>
                        <span className="truncate">{app.name || app.bundleId}</span>
                        <span className="ml-2 font-mono text-[11px] text-muted-foreground">
                          {app.bundleId}
                        </span>
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>

              <Button
                variant="ghost"
                size="icon"
                onClick={loadApps}
                disabled={isPending}
                aria-label="Reload the list from App Store Connect"
                title="Reload the list from App Store Connect"
              >
                {isPending ? (
                  <Loader2 className="size-3.5 animate-spin" />
                ) : (
                  <RefreshCw className="size-3.5" />
                )}
              </Button>

              <Button onClick={runPreview} disabled={isPending || !selectedAppId}>
                {isPending && apps ? <Loader2 className="size-3.5 animate-spin" /> : null}
                Preview
              </Button>
            </div>

            {preview ? <PullDiff preview={preview} /> : null}

            {preview ? (
              <div className="space-y-2">
                {targetsAnotherApp ? (
                  <p className="rounded-md border border-warning/50 bg-warning/10 px-3 py-2 text-xs text-warning">
                    This app is already in the workspace as{" "}
                    <span className="font-mono">{preview.summary.targetBundleId}</span>, and{" "}
                    <span className="font-mono">{draft?.bundleId}</span> is open. Open{" "}
                    <span className="font-mono">{preview.summary.targetBundleId}</span> to pull into
                    it.
                  </p>
                ) : null}
                <div className="flex items-center gap-2">
                  <Button
                    onClick={() => (changes.total > 0 ? setConfirmOpen(true) : apply())}
                    disabled={isPending || targetsAnotherApp}
                  >
                    {preview.summary.createsApp
                      ? `Create ${preview.summary.targetBundleId} from Apple`
                      : "Apply to this workspace"}
                  </Button>
                  <Button variant="ghost" onClick={() => setPreview(null)} disabled={isPending}>
                    Dismiss
                  </Button>
                </div>
              </div>
            ) : null}
          </>
        )}
      </div>

      <ConfirmDialog
        open={confirmOpen}
        onOpenChange={setConfirmOpen}
        title="Discard unsaved changes?"
        description={`Pulling replaces what is in the editor, so ${changes.total} unsaved change${changes.total === 1 ? "" : "s"} would be lost. Nothing on disk is touched either way.`}
        confirmLabel="Discard and pull"
        destructive
        onConfirm={() => {
          setConfirmOpen(false);
          apply();
        }}
      />
    </>
  );
}

function PullDiff({ preview }: { preview: PullPreview }) {
  const { diff, summary, warnings } = preview;

  return (
    <div className="space-y-3 rounded-md border p-4 text-sm">
      <div className="flex flex-wrap items-center gap-2 text-xs">
        <Badge variant="secondary">{summary.products} products</Badge>
        <Badge variant="secondary">{summary.groups} groups</Badge>
        <Badge variant="secondary">{summary.derivedCoefficients} coefficients derived</Badge>
        {summary.overridesKept > 0 ? (
          <Badge variant="outline">{summary.overridesKept} prices pinned</Badge>
        ) : null}
        {summary.createsApp ? (
          <Badge className="bg-info text-info-foreground">
            new app · {summary.targetBundleId}
          </Badge>
        ) : null}
      </div>

      {diff.isEmpty ? (
        <p className="text-sm text-muted-foreground">
          This workspace already matches App Store Connect. Applying would change nothing.
        </p>
      ) : (
        <div className="space-y-3">
          {diff.added.length > 0 ? (
            <DiffSection title={`Added (${diff.added.length})`} tone="success">
              {diff.added.map((product) => (
                <li key={product.productId} className="font-mono text-xs">
                  {product.productId}
                  <span className="ml-2 font-sans text-muted-foreground">{product.kind}</span>
                </li>
              ))}
            </DiffSection>
          ) : null}

          {diff.removed.length > 0 ? (
            <DiffSection title={`Only in this workspace (${diff.removed.length})`} tone="warning">
              {diff.removed.map((product) => (
                <li key={product.productId} className="font-mono text-xs">
                  {product.productId}
                </li>
              ))}
            </DiffSection>
          ) : null}

          {diff.changed.length > 0 ? (
            <DiffSection title={`Changed (${diff.changed.length})`}>
              {diff.changed.map((product) => (
                <li key={product.productId} className="space-y-0.5">
                  <span className="font-mono text-xs">{product.productId}</span>
                  <ul className="ml-4 space-y-0.5">
                    {product.changes.map((change) => (
                      <li key={change.field} className="text-xs text-muted-foreground">
                        {change.field}: <span className="line-through">{change.before}</span>{" "}
                        <span className="text-foreground">{change.after}</span>
                      </li>
                    ))}
                  </ul>
                </li>
              ))}
            </DiffSection>
          ) : null}

          {diff.coefficientsChanged > 0 ? (
            <p className="text-xs text-muted-foreground">
              {/* One expression, so the plural never fuses with the next word:
                  JSX drops the whitespace that sits across a line break. */}
              {`${diff.coefficientsChanged} territory coefficient${
                diff.coefficientsChanged === 1 ? "" : "s"
              } will be recalculated from Apple's prices.`}
            </p>
          ) : null}
        </div>
      )}

      {warnings.length > 0 ? (
        <>
          <Separator />
          <ul className="space-y-1">
            {warnings.map((warning) => (
              <li key={warning} className="text-xs text-warning">
                {warning}
              </li>
            ))}
          </ul>
        </>
      ) : null}
    </div>
  );
}

function DiffSection({
  title,
  tone,
  children,
}: {
  title: string;
  tone?: "success" | "warning";
  children: React.ReactNode;
}) {
  return (
    <div>
      <h4
        className={`text-xs font-medium ${
          tone === "success" ? "text-success" : tone === "warning" ? "text-warning" : ""
        }`}
      >
        {title}
      </h4>
      <ul className="mt-1 space-y-1">{children}</ul>
    </div>
  );
}
