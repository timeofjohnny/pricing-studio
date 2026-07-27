"use client";

import { useState, useTransition } from "react";
import {
  CheckCircle2,
  Coins,
  Loader2,
  RefreshCw,
  Trash2,
  TriangleAlert,
} from "lucide-react";
import { toast } from "sonner";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Separator } from "@/components/ui/separator";
import { ConfirmDialog } from "@/components/studio/confirm-dialog";
import { PageHeader } from "@/components/studio/page-header";
import { ScreenshotPicker } from "@/features/catalog/screenshot-picker";
import { deleteAppAction } from "@/server/actions/app-actions";
import { refreshFxAction, refreshPricePointsAction } from "@/server/actions/library-actions";
import { useStudio, useStudioActions } from "@/features/studio/provider";
import { useWorkspace } from "@/features/studio/workspace-context";

/**
 * App identity and workspace-level maintenance: credentials status, reference
 * data refresh, and deleting an app from the workspace.
 */
export function SettingsScreen() {
  const draft = useStudio((state) => state.draft);
  const tables = useStudio((state) => state.tables);
  const { setAppSettings } = useStudioActions();
  const { ascConfigured } = useWorkspace();

  const [isPending, startTransition] = useTransition();
  const [confirmDelete, setConfirmDelete] = useState(false);

  const currencies = Object.keys(tables.pricePoints).length;
  const pricePointCount = Object.values(tables.pricePoints).reduce(
    (sum, list) => sum + list.length,
    0,
  );

  return (
    <div className="space-y-6 pb-16">
      <PageHeader
        title="Settings"
        description="Identity of the open app, plus the reference data every price depends on."
      />

      <div className="grid gap-6 px-6 xl:grid-cols-2">
        {draft ? (
          <Card>
            <CardHeader>
              <CardTitle className="text-sm">App</CardTitle>
              <CardDescription>
                Stored in{" "}
                <code className="font-mono text-xs">apps/{draft.bundleId}/app.json</code>.
              </CardDescription>
            </CardHeader>

            <CardContent className="space-y-4">
              <div className="grid gap-1.5">
                <Label htmlFor="settings-name">Display name</Label>
                <Input
                  id="settings-name"
                  value={draft.name}
                  onChange={(event) => setAppSettings({ name: event.target.value })}
                  placeholder="Shown in the app switcher"
                />
              </div>

              <div className="grid gap-1.5">
                <Label htmlFor="settings-asc-id">App Store Connect id</Label>
                <Input
                  id="settings-asc-id"
                  value={draft.ascAppId}
                  onChange={(event) =>
                    setAppSettings({ ascAppId: event.target.value.replace(/\D/g, "") })
                  }
                  placeholder="1234567890"
                  className="font-mono"
                  inputMode="numeric"
                />
                <p className="text-[11px] text-muted-foreground">
                  The number in the App Store Connect URL for this app. Required to pull or push.
                </p>
              </div>

              <div className="grid gap-1.5">
                <Label htmlFor="settings-bundle">Bundle id</Label>
                <Input
                  id="settings-bundle"
                  value={draft.bundleId}
                  onChange={(event) => setAppSettings({ bundleId: event.target.value })}
                  className="font-mono"
                />
                <p className="text-[11px] text-warning">
                  Saving a new bundle id renames the folder on disk. Apple never allows the real
                  bundle id to change once an app exists, so only fix genuine typos here.
                </p>
              </div>

              <Separator />

              <div className="grid gap-1.5">
                <Label>Default review screenshot</Label>
                <p className="text-[11px] text-muted-foreground">
                  Used for every product that does not carry its own.
                </p>
                <ScreenshotPicker
                  value={draft.reviewScreenshot}
                  onChange={(reviewScreenshot) => setAppSettings({ reviewScreenshot })}
                />
              </div>

              <Separator />

              <Button
                variant="outline"
                size="sm"
                className="text-destructive hover:bg-destructive/10 hover:text-destructive"
                onClick={() => setConfirmDelete(true)}
              >
                <Trash2 className="size-3.5" />
                Delete this app from the workspace
              </Button>
            </CardContent>
          </Card>
        ) : null}

        <div className="space-y-6">
          <Card>
            <CardHeader>
              <CardTitle className="text-sm">App Store Connect access</CardTitle>
              <CardDescription>
                Credentials are read from the environment, or from the macOS Keychain under the
                service <code className="font-mono text-xs">pricing-studio</code>.
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-3">
              {ascConfigured ? (
                <Alert>
                  <CheckCircle2 className="size-4 text-success" />
                  <AlertTitle>Credentials found</AlertTitle>
                  <AlertDescription>
                    Pull and push are available. Keys are used only to sign requests to Apple.
                  </AlertDescription>
                </Alert>
              ) : (
                <Alert variant="destructive">
                  <TriangleAlert className="size-4" />
                  <AlertTitle>No credentials</AlertTitle>
                  <AlertDescription className="space-y-2">
                    <p>
                      Set <code className="font-mono text-xs">ASC_KEY_ID</code>,{" "}
                      <code className="font-mono text-xs">ASC_ISSUER_ID</code> and{" "}
                      <code className="font-mono text-xs">ASC_PRIVATE_KEY_PEM</code> in{" "}
                      <code className="font-mono text-xs">.env.local</code>, then restart the dev
                      server.
                    </p>
                  </AlertDescription>
                </Alert>
              )}
            </CardContent>
          </Card>

          <Card>
            <CardHeader>
              <CardTitle className="flex items-center gap-2 text-sm">
                <Coins className="size-4" />
                Reference data
              </CardTitle>
              <CardDescription>
                Every computed price is base × coefficient × exchange rate, snapped to a price point
                Apple actually sells.
              </CardDescription>
            </CardHeader>

            <CardContent className="space-y-4">
              <div className="flex flex-wrap items-center gap-3">
                <div className="min-w-40 flex-1">
                  <p className="text-sm font-medium">Exchange rates</p>
                  <p className="text-xs text-muted-foreground">
                    {Object.keys(tables.fx.rates).length} currencies · {tables.fx.date}{" "}
                    <SnapshotAge days={tables.fx.ageDays} />
                  </p>
                </div>
                <Button
                  variant="outline"
                  size="sm"
                  disabled={isPending}
                  onClick={() =>
                    startTransition(async () => {
                      const result = await refreshFxAction();
                      if (!result.ok) toast.error("Refresh failed", { description: result.error });
                      else
                        toast.success("Exchange rates refreshed", {
                          description: `${result.data.currencies} currencies, ${result.data.date}`,
                        });
                    })
                  }
                >
                  {isPending ? (
                    <Loader2 className="size-3.5 animate-spin" />
                  ) : (
                    <RefreshCw className="size-3.5" />
                  )}
                  Refresh
                </Button>
              </div>

              <Separator />

              <div className="flex flex-wrap items-center gap-3">
                <div className="min-w-40 flex-1">
                  <p className="text-sm font-medium">Apple price points</p>
                  <p className="text-xs text-muted-foreground">
                    {currencies === 0
                      ? "Not synced yet — prices are rounded instead of snapped"
                      : `${currencies} currencies · ${pricePointCount.toLocaleString("en-US")} price points`}
                  </p>
                </div>
                <Button
                  variant="outline"
                  size="sm"
                  disabled={isPending || !ascConfigured}
                  onClick={() =>
                    startTransition(async () => {
                      const result = await refreshPricePointsAction();
                      if (!result.ok) toast.error("Sync failed", { description: result.error });
                      else
                        toast.success("Price points synced", {
                          description: `${result.data.currencies} currencies, ${result.data.points.toLocaleString("en-US")} points`,
                        });
                    })
                  }
                >
                  {isPending ? (
                    <Loader2 className="size-3.5 animate-spin" />
                  ) : (
                    <RefreshCw className="size-3.5" />
                  )}
                  Sync
                </Button>
              </div>
              <p className="text-[11px] text-muted-foreground">
                The first sync takes about a minute — Apple exposes price points one currency at a
                time, and the result is cached for a month.
              </p>
            </CardContent>
          </Card>
        </div>
      </div>


      {draft ? (
        <ConfirmDialog
          open={confirmDelete}
          onOpenChange={setConfirmDelete}
          title={`Delete ${draft.bundleId} from this workspace?`}
          description="Removes the local folder and its snapshots. The app and its products in App Store Connect are untouched."
          confirmLabel="Delete"
          destructive
          onConfirm={() => {
            setConfirmDelete(false);
            startTransition(async () => {
              const result = await deleteAppAction(draft.bundleId);
              if (!result.ok) toast.error("Delete failed", { description: result.error });
              else toast.success("App removed from the workspace");
            });
          }}
        />
      ) : null}
    </div>
  );
}

/**
 * How old a snapshot is, in plain words. Rates drift by whole percentage points
 * over a couple of months — enough to move a price a rung or two on Apple's
 * ladder — so age belongs next to the date rather than left to arithmetic.
 */
function SnapshotAge({ days }: { days: number }) {
  if (!Number.isFinite(days)) return null;
  if (days <= 0) return <span className="text-success">· today</span>;
  if (days === 1) return <span>· yesterday</span>;
  if (days <= 3) return <span>· {days} days ago</span>;
  return <span className="text-warning">· {days} days old</span>;
}
