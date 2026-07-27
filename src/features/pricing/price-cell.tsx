"use client";

import { memo } from "react";
import { Pin } from "lucide-react";
import { formatLocalAmount } from "@/core/pricing/resolve";
import { cn } from "@/lib/utils";
import type { CellValue } from "./use-pricing-rows";

/**
 * One price in the grid.
 *
 * Deliberately inert: a button and a string, with no popover, no store
 * subscription and no memo of its own. There are 175 territories × N products of
 * these, so anything mounted per cell is paid for hundreds of times over — the
 * editor itself lives once, at the table level, and opens against whichever cell
 * was clicked.
 */
export interface PriceCellTarget {
  readonly lineId: string;
  readonly territoryCode: string;
  readonly currency: string;
  readonly amount: number;
  readonly usd: number;
  readonly pinned: boolean;
  /** Where to anchor the editor. */
  readonly rect: DOMRect;
}

export const PriceCell = memo(function PriceCell({
  cell,
  lineId,
  territoryCode,
  currency,
  onOpen,
}: {
  cell: CellValue;
  lineId: string;
  territoryCode: string;
  currency: string;
  onOpen: (target: PriceCellTarget) => void;
}) {
  if (!cell.current) {
    return <span className="block px-2 py-1 text-right text-xs text-muted-foreground">—</span>;
  }

  const pinned = cell.current.source === "override";

  return (
    <button
      type="button"
      onClick={(event) =>
        onOpen({
          lineId,
          territoryCode,
          currency,
          amount: cell.current!.amount,
          usd: cell.current!.usd,
          pinned,
          rect: event.currentTarget.getBoundingClientRect(),
        })
      }
      className={cn(
        "flex w-full items-center justify-end gap-1 rounded px-2 py-1 font-mono text-xs tabular transition-colors",
        "hover:bg-accent focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring",
        cell.changed && "font-medium text-primary",
      )}
      title={
        cell.changed && cell.saved
          ? `Saved: ${formatLocalAmount(cell.saved.amount, cell.saved.currency)}`
          : `$${cell.current.usd.toFixed(2)} equivalent`
      }
    >
      {pinned ? <Pin className="size-2.5 shrink-0 text-warning" /> : null}
      {formatLocalAmount(cell.current.amount, cell.current.currency)}
    </button>
  );
});
