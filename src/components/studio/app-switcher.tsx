"use client";

import { useState, useTransition } from "react";
import { Check, ChevronsUpDown, Plus } from "lucide-react";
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
import { cn } from "@/lib/utils";
import { setActiveAppAction } from "@/server/actions/app-actions";
import { useChangeSummary, useStudio } from "@/features/studio/provider";
import { useWorkspace } from "@/features/studio/workspace-context";
import { CreateAppDialog } from "./create-app-dialog";
import { ConfirmDialog } from "./confirm-dialog";

export function AppSwitcher() {
  const { apps } = useWorkspace();
  const draft = useStudio((state) => state.draft);
  const summary = useChangeSummary();

  const [open, setOpen] = useState(false);
  const [creating, setCreating] = useState(false);
  const [pendingSwitch, setPendingSwitch] = useState<string | null>(null);
  const [isPending, startTransition] = useTransition();

  const switchTo = (bundleId: string) => {
    startTransition(async () => {
      const result = await setActiveAppAction(bundleId);
      if (!result.ok) toast.error("Could not switch app", { description: result.error });
    });
  };

  const requestSwitch = (bundleId: string) => {
    setOpen(false);
    if (bundleId === draft?.bundleId) return;
    // Switching replaces the draft, so unsaved work needs a decision first.
    if (summary.total > 0) setPendingSwitch(bundleId);
    else switchTo(bundleId);
  };

  return (
    <>
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger asChild>
          <Button
            variant="outline"
            role="combobox"
            aria-expanded={open}
            className="h-9 w-[15rem] justify-between font-normal"
            disabled={isPending}
          >
            <span className="flex min-w-0 flex-col items-start leading-tight">
              <span className="truncate text-sm">
                {draft ? draft.name || draft.bundleId : "No app selected"}
              </span>
              {draft?.name ? (
                <span className="truncate font-mono text-[10px] text-muted-foreground">
                  {draft.bundleId}
                </span>
              ) : null}
            </span>
            <ChevronsUpDown className="ml-2 size-3.5 shrink-0 opacity-50" />
          </Button>
        </PopoverTrigger>

        <PopoverContent className="w-[19rem] p-0" align="start">
          <Command>
            <CommandInput placeholder="Search apps…" />
            <CommandList>
              <CommandEmpty>No apps in this workspace yet.</CommandEmpty>
              <CommandGroup heading="Apps">
                {apps.map((app) => (
                  <CommandItem
                    key={app.bundleId}
                    value={`${app.bundleId} ${app.name}`}
                    onSelect={() => requestSwitch(app.bundleId)}
                    className="gap-2"
                  >
                    <Check
                      className={cn(
                        "size-3.5",
                        app.bundleId === draft?.bundleId ? "opacity-100" : "opacity-0",
                      )}
                    />
                    <div className="flex min-w-0 flex-1 flex-col">
                      <span className="truncate text-sm">{app.name || app.bundleId}</span>
                      <span className="truncate font-mono text-[10px] text-muted-foreground">
                        {app.bundleId}
                      </span>
                    </div>
                    <span className="shrink-0 text-[10px] text-muted-foreground tabular">
                      {app.productCount} product{app.productCount === 1 ? "" : "s"}
                    </span>
                  </CommandItem>
                ))}
              </CommandGroup>
              <CommandSeparator />
              <CommandGroup>
                <CommandItem
                  onSelect={() => {
                    setOpen(false);
                    setCreating(true);
                  }}
                  className="gap-2"
                >
                  <Plus className="size-3.5" />
                  New app
                </CommandItem>
              </CommandGroup>
            </CommandList>
          </Command>
        </PopoverContent>
      </Popover>

      <CreateAppDialog open={creating} onOpenChange={setCreating} />

      <ConfirmDialog
        open={pendingSwitch !== null}
        onOpenChange={(next) => {
          if (!next) setPendingSwitch(null);
        }}
        title="Discard unsaved changes?"
        description={`Switching apps drops ${summary.total} unsaved change${summary.total === 1 ? "" : "s"} in ${draft?.bundleId ?? "the current app"}.`}
        confirmLabel="Discard and switch"
        destructive
        onConfirm={() => {
          const target = pendingSwitch;
          setPendingSwitch(null);
          if (target) switchTo(target);
        }}
      />
    </>
  );
}
