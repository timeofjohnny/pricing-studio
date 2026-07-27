"use client";

import { useState, useTransition } from "react";
import {
  Check,
  ChevronDown,
  Download,
  Loader2,
  RefreshCw,
  Save,
  Star,
  Trash2,
  Upload,
} from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
  CommandSeparator,
} from "@/components/ui/command";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { ConfirmDialog } from "@/components/studio/confirm-dialog";
import { cn } from "@/lib/utils";
import { useStudio } from "@/features/studio/provider";
import { useWorkspace } from "@/features/studio/workspace-context";
import {
  buildPresetFromSourcesAction,
  deletePresetAction,
  exportPresetAction,
  importPresetAction,
  savePresetFromAppAction,
  setDefaultPresetAction,
} from "@/server/actions/library-actions";
import { downloadJson } from "./download";
import { ROW_ACTIONS_CLASS, RowAction, SaveAsDialog, useFileImport } from "./library-controls";
import { describeDiscard, useApplyPreset } from "./use-apply";

/**
 * Everything to do with pricing presets, from the Pricing header.
 *
 * A preset only means something in relation to the table underneath — it is 175
 * coefficients about to replace the 175 in view — so choosing, creating and
 * discarding them all happen here rather than on a settings page you would have
 * to remember exists.
 */
/** Human name for a dataset id, used in tooltips and toasts. */
function sourceLabel(kind: string): string {
  return kind === "big-mac" ? "Big Mac index" : "World Bank";
}

export function PresetPicker() {
  const draft = useStudio((state) => state.draft);
  const { presets, config } = useWorkspace();

  const [open, setOpen] = useState(false);
  const [captureOpen, setCaptureOpen] = useState(false);
  const [pendingDelete, setPendingDelete] = useState<string | null>(null);
  const [busy, startTask] = useTransition();
  const apply = useApplyPreset();
  const fileImport = useFileImport(importPresetAction);

  if (!draft) return null;
  const current = draft.pricing.source;

  /**
   * Re-download a generated preset's source and rebuild it in place. World Bank
   * figures are revised yearly and the Big Mac index twice a year, so this is
   * maintenance of an existing preset rather than the creation of a new one.
   */
  const rebuild = (slug: string, name: string, kind: string) => {
    setOpen(false);
    const primary = kind === "big-mac" ? "big-mac" : "worldbank-ppp";
    startTask(async () => {
      const result = await buildPresetFromSourcesAction({ slug, name, primary });
      if (!result.ok) {
        toast.error(`Could not rebuild ${name}`, { description: result.error });
        return;
      }
      toast.success(`${name} rebuilt`, {
        description: `${Object.keys(result.data.coefficients).length} territories from fresh ${sourceLabel(primary)} data`,
      });
    });
  };

  return (
    <>
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger asChild>
          <Button
            variant="outline"
            size="sm"
            className="h-8 gap-1.5 font-normal"
            disabled={apply.isPending || busy}
          >
            {busy ? (
              <Loader2 className="size-3.5 animate-spin" />
            ) : (
              <span className="text-muted-foreground">Preset</span>
            )}
            <span className="max-w-40 truncate font-medium">{current ?? "none"}</span>
            <ChevronDown className="size-3.5 opacity-50" />
          </Button>
        </PopoverTrigger>

        <PopoverContent className="w-88 p-0" align="end">
          <Command>
            <CommandInput placeholder="Search presets…" />
            <CommandList className="max-h-96">
              <CommandEmpty>No presets yet — generate one below.</CommandEmpty>

              <CommandGroup heading="Apply to every territory">
                {presets.map((preset) => {
                  const isDefault = config.defaultPresetSlug === preset.slug;
                  return (
                    <CommandItem
                      key={preset.slug}
                      value={preset.name}
                      onSelect={() => {
                        setOpen(false);
                        apply.request(preset.slug);
                      }}
                      className="group/row gap-2"
                    >
                      <Check
                        className={cn(
                          "size-3.5 shrink-0",
                          preset.name === current ? "opacity-100" : "opacity-0",
                        )}
                      />
                      <div className="flex min-w-0 flex-1 flex-col">
                        <span className="flex items-center gap-1 truncate text-sm">
                          {preset.name}
                          {isDefault ? (
                            <Star className="size-3 shrink-0 fill-warning text-warning" />
                          ) : null}
                        </span>
                        <span className="text-[10px] text-muted-foreground tabular">
                          {preset.territoryCount} territories · {preset.bandCount} bands
                        </span>
                      </div>

                      {/* Row actions stay out of the way until hovered, and must not
                          trigger the row's own apply. */}
                      <span className={ROW_ACTIONS_CLASS}>
                        {preset.origin ? (
                          <RowAction
                            label={`Rebuild from ${sourceLabel(preset.origin.kind)} — last built ${preset.origin.generatedAt.slice(0, 10)}`}
                            onClick={() => rebuild(preset.slug, preset.name, preset.origin!.kind)}
                          >
                            <RefreshCw className="size-3" />
                          </RowAction>
                        ) : null}
                        <RowAction
                          label={isDefault ? "Clear default" : "Use for new apps"}
                          onClick={() =>
                            startTask(async () => {
                              const result = await setDefaultPresetAction(
                                isDefault ? null : preset.slug,
                              );
                              if (!result.ok) toast.error(result.error);
                              else
                                toast.success(
                                  isDefault ? "Default cleared" : `${preset.name} is the default`,
                                );
                            })
                          }
                        >
                          <Star
                            className={cn("size-3", isDefault && "fill-warning text-warning")}
                          />
                        </RowAction>
                        <RowAction
                          label="Export"
                          onClick={() =>
                            startTask(async () => {
                              const result = await exportPresetAction(preset.slug);
                              if (!result.ok) toast.error(result.error);
                              else downloadJson(`${preset.slug}.preset.json`, result.data);
                            })
                          }
                        >
                          <Download className="size-3" />
                        </RowAction>
                        <RowAction
                          label="Delete"
                          destructive
                          onClick={() => {
                            setOpen(false);
                            setPendingDelete(preset.slug);
                          }}
                        >
                          <Trash2 className="size-3" />
                        </RowAction>
                      </span>
                    </CommandItem>
                  );
                })}
              </CommandGroup>

              <CommandSeparator />

              <CommandGroup heading="New preset">
                <CommandItem
                  onSelect={() => {
                    setOpen(false);
                    setCaptureOpen(true);
                  }}
                  className="gap-2"
                >
                  <Save className="size-3.5" />
                  <div className="flex min-w-0 flex-1 flex-col">
                    <span className="text-sm">Save these coefficients</span>
                    <span className="text-[10px] text-muted-foreground">
                      Whatever is in the table right now, reusable in other apps
                    </span>
                  </div>
                </CommandItem>

                <CommandItem
                  onSelect={() => {
                    setOpen(false);
                    fileImport.open();
                  }}
                  className="gap-2"
                >
                  <Upload className="size-3.5" />
                  <span className="text-sm">Import from a file</span>
                </CommandItem>
              </CommandGroup>
            </CommandList>
          </Command>
        </PopoverContent>
      </Popover>

      {fileImport.input}

      <SaveAsDialog
        open={captureOpen}
        onOpenChange={setCaptureOpen}
        title="Save these coefficients as a preset"
        description="Captures the per-territory coefficients currently on disk, so they can be applied to another app. Save your edits first if you want them included."
        placeholder={{ slug: "my-ladder", name: "My ladder" }}
        submitLabel="Save preset"
        onSave={({ slug, name }) =>
          savePresetFromAppAction({ bundleId: draft.bundleId, slug, name, overwrite: true })
        }
      />

      <ConfirmDialog
        open={apply.pending !== null}
        onOpenChange={(next) => !next && apply.cancel()}
        title="Replace every coefficient?"
        description={`The preset overwrites all per-territory coefficients and releases pinned prices${describeDiscard(apply.unsavedCount)}. A snapshot is taken first, so this is reversible from History.`}
        confirmLabel="Apply preset"
        onConfirm={apply.confirm}
      />

      <ConfirmDialog
        open={pendingDelete !== null}
        onOpenChange={(next) => !next && setPendingDelete(null)}
        title="Delete this preset?"
        description="Apps already using its coefficients keep them; only the reusable file is removed."
        confirmLabel="Delete"
        destructive
        onConfirm={() => {
          const slug = pendingDelete;
          setPendingDelete(null);
          if (!slug) return;
          startTask(async () => {
            const result = await deletePresetAction(slug);
            if (!result.ok) toast.error(result.error);
            else toast.success("Preset deleted");
          });
        }}
      />
    </>
  );
}


