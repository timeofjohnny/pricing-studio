"use client";

import { useMemo } from "react";
import type { AppDocument, IntroOffer } from "@/core/domain/schema";
import { TERRITORIES, type Territory } from "@/core/domain/territory";
import { collectPriceLines, type PriceLine } from "@/core/pricing/lines";
import { resolvePrice, type PricingContext, type ResolvedPrice } from "@/core/pricing/resolve";
import { useStudio } from "@/features/studio/provider";

/**
 * The pricing grid.
 *
 * Each cell carries both the value being edited and the value on disk, so the
 * table can show "was → now" inline instead of the user having to save and
 * compare. Everything is derived — nothing about the grid is stored.
 */

export interface CellValue {
  readonly current: ResolvedPrice | null;
  readonly saved: ResolvedPrice | null;
  readonly changed: boolean;
}

export interface PricingRow {
  readonly territory: Territory;
  readonly coefficient: number | null;
  readonly savedCoefficient: number | null;
  readonly coefficientChanged: boolean;
  readonly fxRate: number;
  readonly cells: Record<string, CellValue>;
  /** Introductory offer in force here, per subscription product. */
  readonly intro: Record<string, { offer: IntroOffer | null; isOverride: boolean }>;
}

export interface PricingGrid {
  readonly rows: PricingRow[];
  readonly lines: PriceLine[];
  readonly subscriptionIds: string[];
  /** Territories with no coefficient — they would be skipped on push. */
  readonly unpriced: number;
}

function resolveOrNull(
  line: Pick<PriceLine, "basePriceUsd" | "priceOverrides"> | undefined,
  territory: Territory,
  coefficient: number | null,
  pricing: PricingContext,
): ResolvedPrice | null {
  if (!line || coefficient === null) return null;
  return resolvePrice(line, territory, coefficient, pricing);
}

export function usePricingGrid(): PricingGrid {
  const draft = useStudio((state) => state.draft);
  const baseline = useStudio((state) => state.baseline);
  const pricing = useStudio((state) => state.pricing);

  return useMemo(() => {
    if (!draft) return { rows: [], lines: [], subscriptionIds: [], unpriced: 0 };

    const lines = collectPriceLines(draft);
    const savedLines = new Map(
      (baseline ? collectPriceLines(baseline) : []).map((line) => [line.id, line]),
    );
    const subscriptions = draft.products.filter((product) => product.kind === "subscription");

    let unpriced = 0;
    const rows: PricingRow[] = TERRITORIES.map((territory) => {
      const coefficient = draft.pricing.coefficients[territory.code] ?? null;
      const savedCoefficient = baseline?.pricing.coefficients[territory.code] ?? null;
      if (coefficient === null) unpriced += 1;

      const cells: Record<string, CellValue> = {};
      for (const line of lines) {
        const current = resolveOrNull(line, territory, coefficient, pricing);
        const saved = resolveOrNull(
          savedLines.get(line.id),
          territory,
          savedCoefficient,
          pricing,
        );
        cells[line.id] = {
          current,
          saved,
          changed:
            (current?.amount ?? null) !== (saved?.amount ?? null) ||
            current?.source !== saved?.source,
        };
      }

      const intro: PricingRow["intro"] = {};
      for (const product of subscriptions) {
        const override = product.introOfferOverrides[territory.code];
        intro[product.productId] = {
          offer: override !== undefined ? override : product.introOffer,
          isOverride: override !== undefined,
        };
      }

      return {
        territory,
        coefficient,
        savedCoefficient,
        coefficientChanged:
          coefficient !== savedCoefficient &&
          !(
            coefficient !== null &&
            savedCoefficient !== null &&
            Math.abs(coefficient - savedCoefficient) < 1e-9
          ),
        fxRate: pricing.fx.rateToUsd(territory.currency),
        cells,
        intro,
      };
    });

    return {
      rows,
      lines,
      subscriptionIds: subscriptions.map((product) => product.productId),
      unpriced,
    };
  }, [draft, baseline, pricing]);
}

/**
 * Coefficients worth offering as one-click chips.
 *
 * Ranked by how many territories share them, not by value: a document pulled
 * from Apple has coefficients derived per territory, so most values are unique
 * and only the common ones represent a real pricing band.
 */
export function useCoefficientBands(document: AppDocument | null, limit = 6): number[] {
  return useMemo(() => {
    if (!document) return [];

    const frequency = new Map<number, number>();
    for (const value of Object.values(document.pricing.coefficients)) {
      frequency.set(value, (frequency.get(value) ?? 0) + 1);
    }

    return [...frequency.entries()]
      .sort((a, b) => b[1] - a[1] || a[0] - b[0])
      .slice(0, limit)
      .map(([value]) => value)
      .sort((a, b) => a - b);
  }, [document, limit]);
}
