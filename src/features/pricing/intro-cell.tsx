"use client";

import type { IntroOffer } from "@/core/domain/schema";
import { cn } from "@/lib/utils";

/** Compact notation so a whole column of offers stays scannable. */
const DURATION_SHORT: Record<string, string> = {
  THREE_DAYS: "3d",
  ONE_WEEK: "1w",
  TWO_WEEKS: "2w",
  ONE_MONTH: "1mo",
  TWO_MONTHS: "2mo",
  THREE_MONTHS: "3mo",
  SIX_MONTHS: "6mo",
  ONE_YEAR: "1y",
};

const MODE_SHORT: Record<string, string> = {
  FREE_TRIAL: "free",
  PAY_AS_YOU_GO: "PAYG",
  PAY_UP_FRONT: "PUF",
};

export function formatIntroOffer(offer: IntroOffer | null): string {
  if (!offer) return "none";
  const duration = DURATION_SHORT[offer.duration] ?? offer.duration;
  const mode = MODE_SHORT[offer.mode] ?? offer.mode;
  const periods = offer.periods > 1 ? `×${offer.periods}` : "";
  const price = offer.mode !== "FREE_TRIAL" && offer.priceUsd ? ` $${offer.priceUsd}` : "";
  return `${duration} ${mode}${periods}${price}`;
}

export function IntroCell({
  entries,
}: {
  entries: Array<{ productId: string; label: string; offer: IntroOffer | null; isOverride: boolean }>;
}) {
  if (entries.length === 0) {
    return <span className="text-xs text-muted-foreground">—</span>;
  }

  return (
    <div className="flex flex-col gap-0.5">
      {entries.map((entry) => (
        <div
          key={entry.productId}
          className={cn(
            "flex items-baseline gap-1.5 font-mono text-[11px] leading-tight",
            entry.isOverride
              ? "text-warning"
              : entry.offer
                ? "text-muted-foreground"
                : "text-muted-foreground/50",
          )}
          title={`${entry.label}: ${formatIntroOffer(entry.offer)}${entry.isOverride ? " (territory override)" : ""}`}
        >
          <span className="shrink-0 opacity-70">{entry.label}</span>
          <span className="ml-auto truncate">{formatIntroOffer(entry.offer)}</span>
        </div>
      ))}
    </div>
  );
}
