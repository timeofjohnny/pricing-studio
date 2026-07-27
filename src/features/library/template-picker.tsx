"use client";

import { useState, useTransition } from "react";
import {
  ChevronDown,
  Download,
  LayoutTemplate,
  Loader2,
  Save,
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
import { useStudio } from "@/features/studio/provider";
import { useWorkspace } from "@/features/studio/workspace-context";
import {
  deleteTemplateAction,
  exportTemplateAction,
  importTemplateAction,
  saveTemplateFromAppAction,
} from "@/server/actions/library-actions";
import { downloadJson } from "./download";
import { ROW_ACTIONS_CLASS, RowAction, SaveAsDialog, useFileImport } from "./library-controls";
import { describeDiscard, useApplyTemplate } from "./use-apply";

/**
 * Catalog templates, from the Pricing header.
 *
 * A template replaces the product strip below — same reasoning as presets: it
 * belongs next to the thing it overwrites. `{bundle}` in a product id resolves
 * to the open app on apply.
 */
export function TemplatePicker() {
  const draft = useStudio((state) => state.draft);
  const { templates } = useWorkspace();

  const [open, setOpen] = useState(false);
  const [captureOpen, setCaptureOpen] = useState(false);
  const [pendingDelete, setPendingDelete] = useState<string | null>(null);
  const [busy, startTask] = useTransition();
  const apply = useApplyTemplate();
  const fileImport = useFileImport(importTemplateAction);

  if (!draft) return null;

  return (
    <>
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger asChild>
          <Button variant="outline" size="sm" className="gap-1.5" disabled={apply.isPending || busy}>
            {busy ? (
              <Loader2 className="size-3.5 animate-spin" />
            ) : (
              <LayoutTemplate className="size-3.5" />
            )}
            Template
            <ChevronDown className="size-3.5 opacity-50" />
          </Button>
        </PopoverTrigger>

        <PopoverContent className="w-88 p-0" align="end">
          <Command>
            <CommandInput placeholder="Search templates…" />
            <CommandList className="max-h-96">
              <CommandEmpty>No templates yet — capture this catalog below.</CommandEmpty>

              <CommandGroup heading="Replace products and groups">
                {templates.map((template) => (
                  <CommandItem
                    key={template.slug}
                    value={template.name}
                    onSelect={() => {
                      setOpen(false);
                      apply.request(template.slug);
                    }}
                    className="group/row gap-2"
                  >
                    <div className="flex min-w-0 flex-1 flex-col">
                      <span className="truncate text-sm">{template.name}</span>
                      <span className="text-[10px] text-muted-foreground tabular">
                        {template.productCount} product{template.productCount === 1 ? "" : "s"}
                        {template.groupCount > 0
                          ? ` · ${template.groupCount} group${template.groupCount === 1 ? "" : "s"}`
                          : ""}
                      </span>
                    </div>

                    <span className={ROW_ACTIONS_CLASS}>
                      <RowAction
                        label="Export"
                        onClick={() =>
                          startTask(async () => {
                            const result = await exportTemplateAction(template.slug);
                            if (!result.ok) toast.error(result.error);
                            else downloadJson(`${template.slug}.template.json`, result.data);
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
                          setPendingDelete(template.slug);
                        }}
                      >
                        <Trash2 className="size-3" />
                      </RowAction>
                    </span>
                  </CommandItem>
                ))}
              </CommandGroup>

              <CommandSeparator />

              <CommandGroup heading="Create">
                <CommandItem
                  onSelect={() => {
                    setOpen(false);
                    setCaptureOpen(true);
                  }}
                  className="gap-2"
                >
                  <Save className="size-3.5" />
                  <div className="flex min-w-0 flex-1 flex-col">
                    <span className="text-sm">From this catalog</span>
                    <span className="text-[10px] text-muted-foreground">
                      Products, groups, localizations and offers — never prices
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
        title="Save this catalog as a template"
        description={
          <>
            Product ids starting with{" "}
            <code className="font-mono text-xs">{draft.bundleId}</code> become{" "}
            <code className="font-mono text-xs">{"{bundle}"}</code>, so the template applies cleanly
            to other apps.
          </>
        }
        placeholder={{ slug: "three-tier-subscription", name: "Three-tier subscription" }}
        submitLabel="Save template"
        onSave={({ slug, name }) =>
          saveTemplateFromAppAction({ bundleId: draft.bundleId, slug, name, overwrite: true })
        }
      />


      <ConfirmDialog
        open={apply.pending !== null}
        onOpenChange={(next) => !next && apply.cancel()}
        title="Replace the current catalog?"
        description={`Every product and subscription group is replaced by the template${describeDiscard(apply.unsavedCount)}. A snapshot is taken first, so this is reversible from History.`}
        confirmLabel="Apply template"
        destructive
        onConfirm={apply.confirm}
      />

      <ConfirmDialog
        open={pendingDelete !== null}
        onOpenChange={(next) => !next && setPendingDelete(null)}
        title="Delete this template?"
        description="Apps created from it are unaffected."
        confirmLabel="Delete"
        destructive
        onConfirm={() => {
          const slug = pendingDelete;
          setPendingDelete(null);
          if (!slug) return;
          startTask(async () => {
            const result = await deleteTemplateAction(slug);
            if (!result.ok) toast.error(result.error);
            else toast.success("Template deleted");
          });
        }}
      />
    </>
  );
}


