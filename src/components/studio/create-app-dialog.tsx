"use client";

import { useState, useTransition } from "react";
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
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { createAppAction } from "@/server/actions/app-actions";
import { useWorkspace } from "@/features/studio/workspace-context";

const NO_PRESET = "__none__";

export function CreateAppDialog({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const { presets, config } = useWorkspace();
  const [bundleId, setBundleId] = useState("");
  const [name, setName] = useState("");
  const [ascAppId, setAscAppId] = useState("");
  const [presetSlug, setPresetSlug] = useState<string>(config.defaultPresetSlug ?? NO_PRESET);
  const [isPending, startTransition] = useTransition();

  const submit = () => {
    startTransition(async () => {
      const result = await createAppAction({
        bundleId: bundleId.trim(),
        name: name.trim(),
        ascAppId: ascAppId.trim(),
        presetSlug: presetSlug === NO_PRESET ? null : presetSlug,
      });
      if (!result.ok) {
        toast.error("Could not create the app", { description: result.error });
        return;
      }
      toast.success(`Created ${result.data.bundleId}`);
      setBundleId("");
      setName("");
      setAscAppId("");
      onOpenChange(false);
    });
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>New app</DialogTitle>
          <DialogDescription>
            Creates <code className="font-mono text-xs">apps/&lt;bundle id&gt;/app.json</code>. You
            can fill in the App Store Connect id later, or pull the whole catalog from Apple.
          </DialogDescription>
        </DialogHeader>

        <div className="grid gap-4">
          <div className="grid gap-1.5">
            <Label htmlFor="new-app-bundle">Bundle id</Label>
            <Input
              id="new-app-bundle"
              value={bundleId}
              onChange={(event) => setBundleId(event.target.value)}
              placeholder="com.example.app"
              className="font-mono"
              autoFocus
            />
          </div>

          <div className="grid grid-cols-2 gap-4">
            <div className="grid gap-1.5">
              <Label htmlFor="new-app-name">Display name</Label>
              <Input
                id="new-app-name"
                value={name}
                onChange={(event) => setName(event.target.value)}
                placeholder="Example"
              />
            </div>
            <div className="grid gap-1.5">
              <Label htmlFor="new-app-asc">App Store Connect id</Label>
              <Input
                id="new-app-asc"
                value={ascAppId}
                onChange={(event) => setAscAppId(event.target.value.replace(/\D/g, ""))}
                placeholder="1234567890"
                className="font-mono"
                inputMode="numeric"
              />
            </div>
          </div>

          <div className="grid gap-1.5">
            <Label htmlFor="new-app-preset">Starting pricing preset</Label>
            <Select value={presetSlug} onValueChange={setPresetSlug}>
              <SelectTrigger id="new-app-preset">
                <SelectValue placeholder="Choose a preset" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value={NO_PRESET}>No preset — start empty</SelectItem>
                {presets.map((preset) => (
                  <SelectItem key={preset.slug} value={preset.slug}>
                    {preset.name} · {preset.territoryCount} territories
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <p className="text-xs text-muted-foreground">
              A preset fills in the per-territory coefficients so prices can be computed right away.
            </p>
          </div>
        </div>

        <DialogFooter>
          <Button variant="ghost" onClick={() => onOpenChange(false)} disabled={isPending}>
            Cancel
          </Button>
          <Button onClick={submit} disabled={isPending || bundleId.trim().length === 0}>
            {isPending ? <Loader2 className="size-3.5 animate-spin" /> : null}
            Create app
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
