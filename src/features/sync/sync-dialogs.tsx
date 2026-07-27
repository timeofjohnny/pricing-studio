"use client";

import { useState } from "react";
import { CloudDownload, CloudUpload } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { useWorkspace } from "@/features/studio/workspace-context";
import { PullPanel } from "./pull-panel";
import { PushPanel } from "./push-panel";

/**
 * Pull and push, reached from the pricing header.
 *
 * Both are occasional, deliberate operations against Apple, and both preview
 * before they write — so a dialog fits them better than a screen: it interrupts,
 * gets confirmed, and gets out of the way, leaving the table underneath.
 */
export function SyncActions() {
  const { ascConfigured } = useWorkspace();
  const [pullOpen, setPullOpen] = useState(false);
  const [pushOpen, setPushOpen] = useState(false);

  return (
    <>
      <Button variant="outline" size="sm" onClick={() => setPullOpen(true)}>
        <CloudDownload className="size-3.5" />
        Pull
      </Button>

      <Button size="sm" onClick={() => setPushOpen(true)}>
        <CloudUpload className="size-3.5" />
        Push
      </Button>

      <Dialog open={pullOpen} onOpenChange={setPullOpen}>
        <DialogContent className="max-h-[85svh] overflow-y-auto sm:max-w-2xl">
          <DialogHeader>
            <DialogTitle>Pull from App Store Connect</DialogTitle>
            <DialogDescription>
              Reads the live catalog, prices and offers, then works out the per-territory
              coefficients that reproduce them. Anything the coefficients cannot explain is kept as
              a pinned price.
            </DialogDescription>
          </DialogHeader>
          {/* Mounted only while open so each visit starts from a clean preview. */}
          {pullOpen ? <PullPanel configured={ascConfigured} /> : null}
        </DialogContent>
      </Dialog>

      <Dialog open={pushOpen} onOpenChange={setPushOpen}>
        <DialogContent className="max-h-[85svh] overflow-y-auto sm:max-w-3xl">
          <DialogHeader>
            <DialogTitle>Push to App Store Connect</DialogTitle>
            <DialogDescription>
              Writes products, localizations, availability, prices and offers. Every step compares
              against what Apple already holds, so a repeated push does almost nothing.
            </DialogDescription>
          </DialogHeader>
          {pushOpen ? <PushPanel configured={ascConfigured} /> : null}
        </DialogContent>
      </Dialog>
    </>
  );
}
