"use client";

import { AlertTriangle, Info } from "lucide-react";

/**
 * Conditions worth knowing about but not worth blocking on: stale reference
 * data, an app directory still in the 1.x format.
 */
export function WorkspaceNotices({
  notices,
  unmigrated,
}: {
  notices: string[];
  unmigrated: string[];
}) {
  if (notices.length === 0 && unmigrated.length === 0) return null;

  return (
    <div className="space-y-px border-b">
      {unmigrated.length > 0 ? (
        <div className="flex items-start gap-2 bg-warning/10 px-4 py-2 text-xs text-foreground">
          <AlertTriangle className="mt-px size-3.5 shrink-0 text-warning" />
          <p>
            <span className="font-medium">
              {unmigrated.length} app{unmigrated.length === 1 ? "" : "s"} still use the old format
            </span>{" "}
            ({unmigrated.join(", ")}). Run <code className="font-mono">npm run migrate</code> to
            convert them.
          </p>
        </div>
      ) : null}

      {notices.map((notice) => (
        <div
          key={notice}
          className="flex items-start gap-2 bg-muted/60 px-4 py-2 text-xs text-muted-foreground"
        >
          <Info className="mt-px size-3.5 shrink-0" />
          <p>{notice}</p>
        </div>
      ))}
    </div>
  );
}
