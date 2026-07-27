"use client";

import { useState } from "react";
import { Trash2 } from "lucide-react";
import { toast } from "sonner";
import { Badge } from "@/components/ui/badge";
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
import { subscriptionGroupSchema, type SubscriptionGroup } from "@/core/domain/schema";
import { useStudio, useStudioActions } from "@/features/studio/provider";
import { ConfirmDialog } from "@/components/studio/confirm-dialog";
import { GroupLocalizationEditor } from "./localization-editor";

/**
 * Subscription groups. Membership is edited from each product, so this dialog
 * covers the group's own identity and the names customers see in their
 * subscription settings.
 */

export function GroupDialog({
  open,
  onOpenChange,
  referenceName,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  referenceName: string;
}) {
  const draft = useStudio((state) => state.draft);
  const existing = draft?.subscriptionGroups.find((g) => g.referenceName === referenceName) ?? null;
  if (!existing) return null;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-xl">
        {/* Remounted per visit so the form always reflects the stored group. */}
        {open ? (
          <GroupForm
            key={referenceName}
            referenceName={referenceName}
            initial={existing}
            onClose={() => onOpenChange(false)}
          />
        ) : null}
      </DialogContent>
    </Dialog>
  );
}

function GroupForm({
  referenceName,
  initial,
  onClose,
}: {
  referenceName: string;
  initial: SubscriptionGroup;
  onClose: () => void;
}) {
  const draft = useStudio((state) => state.draft);
  const { upsertGroup, removeGroup } = useStudioActions();
  const [value, setValue] = useState<SubscriptionGroup>(initial);
  const [confirmDelete, setConfirmDelete] = useState(false);

  const members = draft?.products.filter((p) => value.productIds.includes(p.productId)) ?? [];

  const submit = () => {
    const parsed = subscriptionGroupSchema.safeParse({
      ...value,
      referenceName: value.referenceName.trim(),
    });
    if (!parsed.success) {
      toast.error("Check the group details", {
        description: parsed.error.issues.map((issue) => issue.message).join("; "),
      });
      return;
    }

    const duplicate = draft?.subscriptionGroups.some(
      (group) =>
        group.referenceName === parsed.data.referenceName && group.referenceName !== referenceName,
    );
    if (duplicate) {
      toast.error(`A group named ${parsed.data.referenceName} already exists`);
      return;
    }

    upsertGroup(parsed.data, referenceName);
    onClose();
  };

  return (
    <>
        <DialogHeader>
          <DialogTitle>Edit group</DialogTitle>
          <DialogDescription>
            Subscriptions in one group are mutually exclusive — a customer upgrades or downgrades
            between them rather than holding two at once.
          </DialogDescription>
        </DialogHeader>

        <div className="grid gap-4">
          <div className="grid gap-1.5">
            <Label htmlFor="group-name">Reference name</Label>
            <Input
              id="group-name"
              value={value.referenceName}
              onChange={(event) =>
                setValue((current) => ({ ...current, referenceName: event.target.value }))
              }
              placeholder="Pro Access"
            />
          </div>

          <div className="grid gap-1.5">
            <Label>Members</Label>
            {value.productIds.length === 0 ? (
              <p className="text-xs text-muted-foreground">
                No subscriptions yet. Assign them from each product&apos;s editor.
              </p>
            ) : (
              <div className="flex flex-wrap gap-1.5">
                {value.productIds.map((productId) => (
                  <Badge key={productId} variant="secondary" className="font-mono text-[11px]">
                    {productId}
                  </Badge>
                ))}
              </div>
            )}
          </div>

          <div className="grid gap-1.5">
            <GroupLocalizationEditor
              value={value.localizations}
              fallbackName={value.referenceName}
              onChange={(localizations) => setValue((current) => ({ ...current, localizations }))}
            />
          </div>
        </div>

        <DialogFooter className="sm:justify-between">
          {/* Deleting is only offered for a group that exists; a half-filled new
              one is dismissed with Cancel. */}
          <Button
            variant="ghost"
            size="sm"
            className="text-muted-foreground hover:bg-destructive/10 hover:text-destructive"
            onClick={() => setConfirmDelete(true)}
          >
            <Trash2 className="size-3.5" />
            Delete group
          </Button>

          <div className="flex gap-2">
            <Button variant="ghost" onClick={onClose}>
              Cancel
            </Button>
            <Button onClick={submit}>Apply changes</Button>
          </div>
        </DialogFooter>

        <ConfirmDialog
          open={confirmDelete}
          onOpenChange={setConfirmDelete}
          title={`Delete group "${referenceName}"?`}
          description={
            members.length > 0
              ? `${members.length} subscription${members.length === 1 ? "" : "s"} would be left without a group. Apple pushes subscriptions through their group, so they would be skipped until reassigned. Nothing is written until you save.`
              : "The group has no members. Nothing is written until you save."
          }
          confirmLabel="Delete group"
          destructive
          onConfirm={() => {
            removeGroup(referenceName);
            setConfirmDelete(false);
            onClose();
          }}
        />
    </>
  );
}
