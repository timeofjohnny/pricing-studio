"use client";

import { useState } from "react";
import { cn } from "@/lib/utils";

/**
 * Inline coefficient editor.
 *
 * While the field has focus it holds raw text, so a half-typed "0." is not
 * rewritten mid-keystroke; the rest of the time it simply displays the stored
 * value. Committing happens on blur or Enter, and Escape abandons the edit.
 */
export function CoefficientInput({
  value,
  changed,
  onCommit,
}: {
  value: number | null;
  changed: boolean;
  onCommit: (next: number) => void;
}) {
  // `null` means "not editing" — the input then mirrors the stored value, which
  // avoids having to sync two sources of truth in an effect.
  const [typed, setTyped] = useState<string | null>(null);
  const text = typed ?? formatCoefficient(value);

  const commit = () => {
    const raw = typed;
    setTyped(null);
    if (raw === null) return;

    const parsed = Number.parseFloat(raw.replace(",", "."));
    if (!Number.isFinite(parsed) || parsed <= 0) return;

    const rounded = Math.round(parsed * 1000) / 1000;
    if (value !== null && Math.abs(rounded - value) < 1e-9) return;
    onCommit(rounded);
  };

  return (
    <input
      value={text}
      onChange={(event) => setTyped(event.target.value)}
      onFocus={(event) => {
        setTyped(formatCoefficient(value));
        event.currentTarget.select();
      }}
      onBlur={commit}
      onKeyDown={(event) => {
        if (event.key === "Enter") {
          event.currentTarget.blur();
        } else if (event.key === "Escape") {
          setTyped(null);
          event.currentTarget.blur();
        }
      }}
      inputMode="decimal"
      aria-label="Coefficient"
      className={cn(
        "h-6 w-16 rounded border bg-transparent px-1.5 text-right font-mono text-xs tabular",
        "focus:border-ring focus:outline-none focus:ring-1 focus:ring-ring",
        changed
          ? "border-warning/60 bg-warning/10 font-medium"
          : "border-transparent hover:border-input",
        value === null && "text-muted-foreground",
      )}
      placeholder="—"
    />
  );
}

function formatCoefficient(value: number | null): string {
  if (value === null) return "";
  return String(Math.round(value * 1000) / 1000);
}
