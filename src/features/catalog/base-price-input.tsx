"use client";

import { useState } from "react";
import { cn } from "@/lib/utils";

/**
 * The base USD price, edited in place.
 *
 * Every territory's price is derived from this number, so a change here repaints
 * the whole table below. Committing on blur or Enter — rather than on every
 * keystroke — means a half-typed "1" never briefly reprices 175 rows.
 */
export function BasePriceInput({
  value,
  onCommit,
}: {
  value: number;
  onCommit: (next: number) => void;
}) {
  const [typed, setTyped] = useState<string | null>(null);
  const text = typed ?? value.toFixed(2);

  const commit = () => {
    const raw = typed;
    setTyped(null);
    if (raw === null) return;

    const parsed = Number.parseFloat(raw.replace(",", "."));
    if (!Number.isFinite(parsed) || parsed <= 0) return;

    const rounded = Math.round(parsed * 100) / 100;
    if (Math.abs(rounded - value) < 1e-9) return;
    onCommit(rounded);
  };

  return (
    <span className="flex items-center">
      <span className="text-xs text-muted-foreground">$</span>
      <input
        value={text}
        onChange={(event) => setTyped(event.target.value)}
        onFocus={(event) => {
          setTyped(value.toFixed(2));
          event.currentTarget.select();
        }}
        onBlur={commit}
        onKeyDown={(event) => {
          if (event.key === "Enter") event.currentTarget.blur();
          else if (event.key === "Escape") {
            setTyped(null);
            event.currentTarget.blur();
          }
        }}
        inputMode="decimal"
        aria-label="Base price in USD"
        className={cn(
          "h-6 w-14 rounded border border-transparent bg-transparent px-1 text-right font-mono text-xs tabular",
          "hover:border-input focus:border-ring focus:outline-none focus:ring-1 focus:ring-ring",
        )}
      />
    </span>
  );
}
