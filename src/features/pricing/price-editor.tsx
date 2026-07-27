"use client";

import { useMemo, useState } from "react";
import { Check, RotateCcw } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Command,
  CommandEmpty,
  CommandInput,
  CommandItem,
  CommandList,
} from "@/components/ui/command";
import { Popover, PopoverAnchor, PopoverContent } from "@/components/ui/popover";
import { formatLocalAmount } from "@/core/pricing/resolve";
import { useStudio, useStudioActions } from "@/features/studio/provider";
import type { PriceCellTarget } from "./price-cell";

/**
 * The price editor — one instance for the whole table.
 *
 * It anchors itself to the rectangle of whichever cell was clicked, so the grid
 * pays for a single popover instead of one per cell. Only prices Apple actually
 * sells are offered: a free-form number would be silently re-snapped on push.
 */

/** Apple lists ~800 price points per currency; rendering them all is pointless. */
const WINDOW_BELOW = 12;
const WINDOW_ABOVE = 24;
const SEARCH_LIMIT = 60;

export function PriceEditor({
  target,
  onClose,
}: {
  target: PriceCellTarget | null;
  onClose: () => void;
}) {
  const pricing = useStudio((state) => state.pricing);
  const { setPriceOverride } = useStudioActions();
  const [query, setQuery] = useState("");

  const ladder = useMemo(
    () => (target ? pricing.pricePoints.forCurrency(target.currency) : []),
    [pricing, target],
  );

  /**
   * Without a query, show a band around the current price — the prices a person
   * actually chooses between. With one, search the whole ladder but cap the
   * output, since the list is a picker and not a report.
   */
  const { visible, hiddenCount } = useMemo(() => {
    if (!target || ladder.length === 0) return { visible: [], hiddenCount: 0 };

    const trimmed = query.trim();
    if (trimmed) {
      const matches = ladder.filter((price) => String(price).includes(trimmed));
      return {
        visible: matches.slice(0, SEARCH_LIMIT),
        hiddenCount: Math.max(0, matches.length - SEARCH_LIMIT),
      };
    }

    let nearest = 0;
    for (let index = 1; index < ladder.length; index++) {
      if (Math.abs(ladder[index]! - target.amount) < Math.abs(ladder[nearest]! - target.amount)) {
        nearest = index;
      }
    }
    const start = Math.max(0, nearest - WINDOW_BELOW);
    const end = Math.min(ladder.length, nearest + WINDOW_ABOVE);
    return { visible: ladder.slice(start, end), hiddenCount: ladder.length - (end - start) };
  }, [ladder, query, target]);

  const close = () => {
    setQuery("");
    onClose();
  };

  return (
    <Popover open={target !== null} onOpenChange={(open) => !open && close()}>
      {/* A zero-interaction anchor placed over the clicked cell. */}
      <PopoverAnchor asChild>
        <span
          aria-hidden
          className="pointer-events-none fixed"
          style={
            target
              ? {
                  left: target.rect.left,
                  top: target.rect.top,
                  width: target.rect.width,
                  height: target.rect.height,
                }
              : { left: 0, top: 0 }
          }
        />
      </PopoverAnchor>

      <PopoverContent className="w-64 p-0" align="end">
        {target ? (
          <>
            <div className="border-b px-3 py-2">
              <p className="text-xs font-medium">
                {target.territoryCode} · {target.currency}
              </p>
              <p className="mt-0.5 text-[11px] text-muted-foreground">
                {target.pinned
                  ? "Pinned to this exact price."
                  : `Computed from the coefficient. $${target.usd.toFixed(2)} equivalent.`}
              </p>
            </div>

            {ladder.length === 0 ? (
              <p className="px-3 py-4 text-xs text-muted-foreground">
                Apple&apos;s price points for {target.currency} have not been synced yet. Sync them
                from Settings to pin an exact price.
              </p>
            ) : (
              // Filtering is ours: cmdk would score all 800 entries on every keystroke.
              <Command shouldFilter={false}>
                <CommandInput
                  placeholder="Filter price points…"
                  value={query}
                  onValueChange={setQuery}
                />
                <CommandList className="max-h-64">
                  <CommandEmpty>No matching price point.</CommandEmpty>
                  {visible.map((price) => (
                    <CommandItem
                      key={price}
                      value={String(price)}
                      onSelect={() => {
                        setPriceOverride(target.lineId, target.territoryCode, price);
                        close();
                      }}
                      className="justify-between font-mono text-xs tabular"
                    >
                      {formatLocalAmount(price, target.currency)}
                      {Math.abs(price - target.amount) < 0.005 ? (
                        <Check className="size-3.5" />
                      ) : null}
                    </CommandItem>
                  ))}
                  {hiddenCount > 0 ? (
                    <p className="px-2 py-1.5 text-[11px] text-muted-foreground">
                      {hiddenCount} more — type to search
                    </p>
                  ) : null}
                </CommandList>
              </Command>
            )}

            {target.pinned ? (
              <div className="border-t p-1">
                <Button
                  variant="ghost"
                  size="sm"
                  className="h-7 w-full justify-start text-xs"
                  onClick={() => {
                    setPriceOverride(target.lineId, target.territoryCode, null);
                    close();
                  }}
                >
                  <RotateCcw className="size-3.5" />
                  Back to the computed price
                </Button>
              </div>
            ) : null}
          </>
        ) : null}
      </PopoverContent>
    </Popover>
  );
}
