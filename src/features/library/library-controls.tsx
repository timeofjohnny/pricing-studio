"use client";

import { useRef, useState, useTransition } from "react";
import { Loader2 } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { cn } from "@/lib/utils";
import type { ActionResult } from "@/server/actions/result";

/**
 * Pieces shared by the preset and template menus.
 *
 * The two libraries behave identically — list, apply, capture, import, export,
 * delete — and differ only in what they contain. Keeping the shared mechanics
 * here means a fix to the click handling or the save form lands in both.
 */

/**
 * A small action inside a command-menu row: star, download, delete.
 *
 * Both handlers stop propagation because the row itself is a button that applies
 * the item — without this, deleting a preset would apply it on the way out.
 */
export function RowAction({
  label,
  destructive = false,
  onClick,
  children,
}: {
  label: string;
  destructive?: boolean;
  onClick: () => void;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      onPointerDown={(event) => event.stopPropagation()}
      onClick={(event) => {
        event.stopPropagation();
        onClick();
      }}
      className={cn(
        "rounded p-1 text-muted-foreground hover:bg-background",
        destructive ? "hover:text-destructive" : "hover:text-foreground",
      )}
    >
      {children}
    </button>
  );
}

/** Row actions only appear on hover or keyboard focus, to keep the list quiet. */
export const ROW_ACTIONS_CLASS =
  "flex shrink-0 items-center opacity-0 transition-opacity group-hover/row:opacity-100 group-aria-selected/row:opacity-100";

/**
 * Naming and saving a captured preset or template. Both are "give it a file name
 * and a label, then write it", so the form is one component with the wording
 * passed in.
 */
export function SaveAsDialog({
  open,
  onOpenChange,
  title,
  description,
  placeholder,
  submitLabel,
  onSave,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  description: React.ReactNode;
  placeholder: { slug: string; name: string };
  submitLabel: string;
  onSave: (input: { slug: string; name: string }) => Promise<ActionResult<{ name: string }>>;
}) {
  const [slug, setSlug] = useState("");
  const [name, setName] = useState("");
  const [isPending, startTransition] = useTransition();

  const submit = () => {
    startTransition(async () => {
      const result = await onSave({ slug: slug.trim(), name: name.trim() || slug.trim() });
      if (!result.ok) {
        toast.error("Could not save", { description: result.error });
        return;
      }
      toast.success(`Saved ${result.data.name}`);
      setSlug("");
      setName("");
      onOpenChange(false);
    });
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>{description}</DialogDescription>
        </DialogHeader>

        <div className="grid gap-3">
          <div className="grid gap-1.5">
            <Label htmlFor="save-as-slug">File name</Label>
            <Input
              id="save-as-slug"
              value={slug}
              onChange={(event) => setSlug(event.target.value)}
              placeholder={placeholder.slug}
              className="font-mono text-sm"
              autoFocus
            />
          </div>
          <div className="grid gap-1.5">
            <Label htmlFor="save-as-name">Display name</Label>
            <Input
              id="save-as-name"
              value={name}
              onChange={(event) => setName(event.target.value)}
              placeholder={placeholder.name}
            />
          </div>
        </div>

        <DialogFooter>
          <Button variant="ghost" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button onClick={submit} disabled={isPending || !slug.trim()}>
            {isPending ? <Loader2 className="size-3.5 animate-spin" /> : null}
            {submitLabel}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/**
 * A hidden file input plus the button wiring to open it. Returns the element to
 * render and the trigger to call, so a command item can start an import without
 * every menu re-implementing the plumbing.
 */
export function useFileImport(
  onFile: (data: FormData) => Promise<ActionResult<{ name: string }>>,
): { open: () => void; input: React.ReactNode } {
  const ref = useRef<HTMLInputElement>(null);
  const [, startTransition] = useTransition();

  return {
    open: () => ref.current?.click(),
    input: (
      <input
        ref={ref}
        type="file"
        accept="application/json,.json"
        className="hidden"
        onChange={(event) => {
          const file = event.target.files?.[0];
          event.target.value = "";
          if (!file) return;
          const data = new FormData();
          data.set("file", file);
          startTransition(async () => {
            const result = await onFile(data);
            if (!result.ok) toast.error("Import failed", { description: result.error });
            else toast.success(`Imported ${result.data.name}`);
          });
        }}
      />
    ),
  };
}
