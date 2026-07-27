"use client";

import { memo, useCallback, useState } from "react";
import { ArrowDown, ArrowUp, ChevronsUpDown } from "lucide-react";
import { Checkbox } from "@/components/ui/checkbox";
import { cn } from "@/lib/utils";
import { regionName } from "@/core/domain/territory";
import type { PriceLine } from "@/core/pricing/lines";
import { CoefficientInput } from "./coefficient-input";
import { IntroCell } from "./intro-cell";
import { PriceCell, type PriceCellTarget } from "./price-cell";
import { PriceEditor } from "./price-editor";
import type { PricingRow } from "./use-pricing-rows";

/**
 * The territory grid.
 *
 * Identity columns (selection, code, territory) are pinned so a row never loses
 * meaning while scrolling a wide catalog sideways. Row height is deliberately
 * tight — this table is read in bulk, and fitting more of the world on screen
 * matters more than airy padding.
 *
 * Performance: rows are memoised and receive only primitives plus stable
 * callbacks, so re-sorting reorders the DOM without re-rendering a single cell.
 * Nothing heavy is mounted per cell — the price editor exists once for the whole
 * table and anchors itself to whichever cell was clicked.
 */

export type SortKey =
  | "region"
  | "code"
  | "name"
  | "currency"
  | "fx"
  | "coefficient"
  | `line:${string}`;

export interface SortState {
  key: SortKey;
  direction: "asc" | "desc";
}

export interface SubscriptionColumn {
  productId: string;
  label: string;
}

const STICKY = {
  select: "left-0 w-9",
  code: "left-9 w-[3.75rem]",
  name: "left-[6.5rem] w-52",
} as const;

export function PricingTable({
  rows,
  lines,
  subscriptions,
  selected,
  sort,
  onSortChange,
  onToggleRow,
  onToggleAll,
  onCoefficientChange,
}: {
  rows: PricingRow[];
  lines: PriceLine[];
  subscriptions: SubscriptionColumn[];
  selected: ReadonlySet<string>;
  sort: SortState;
  onSortChange: (key: SortKey) => void;
  onToggleRow: (territoryCode: string, selected: boolean) => void;
  onToggleAll: (selected: boolean) => void;
  onCoefficientChange: (territoryCode: string, coefficient: number) => void;
}) {
  const [editorTarget, setEditorTarget] = useState<PriceCellTarget | null>(null);
  const closeEditor = useCallback(() => setEditorTarget(null), []);
  const openEditor = useCallback((target: PriceCellTarget) => setEditorTarget(target), []);

  const allSelected = rows.length > 0 && rows.every((row) => selected.has(row.territory.code));
  const someSelected = rows.some((row) => selected.has(row.territory.code));

  return (
    <div className="relative overflow-auto scrollbar-thin">
      <table className="w-full border-separate border-spacing-0 text-sm">
        <thead className="sticky top-0 z-20">
          <tr>
            <HeaderCell className={cn(STICKY.select, "z-30 px-2")} sticky>
              <Checkbox
                checked={allSelected ? true : someSelected ? "indeterminate" : false}
                onCheckedChange={(checked) => onToggleAll(checked === true)}
                aria-label="Select all visible territories"
              />
            </HeaderCell>

            <SortableHeader
              className={cn(STICKY.code, "z-30")}
              sticky
              label="Code"
              sortKey="code"
              sort={sort}
              onSortChange={onSortChange}
            />
            <SortableHeader
              className={cn(STICKY.name, "z-30 border-r")}
              sticky
              label="Territory"
              sortKey="name"
              sort={sort}
              onSortChange={onSortChange}
            />
            <SortableHeader
              className="w-40"
              label="Region"
              sortKey="region"
              sort={sort}
              onSortChange={onSortChange}
            />
            <SortableHeader
              className="w-16"
              label="Cur"
              sortKey="currency"
              sort={sort}
              onSortChange={onSortChange}
            />
            <SortableHeader
              className="w-24 text-right"
              align="right"
              label="Per USD"
              sortKey="fx"
              sort={sort}
              onSortChange={onSortChange}
            />
            <SortableHeader
              className="w-24 text-right"
              align="right"
              label="Coef"
              sortKey="coefficient"
              sort={sort}
              onSortChange={onSortChange}
            />

            {subscriptions.length > 0 ? (
              <HeaderCell className="w-56 whitespace-nowrap">Intro offers</HeaderCell>
            ) : null}

            {lines.map((line) => (
              <SortableHeader
                key={line.id}
                className="w-32"
                align="right"
                label={line.label}
                title={line.id}
                promotion={line.kind === "promotion"}
                sortKey={`line:${line.id}`}
                sort={sort}
                onSortChange={onSortChange}
              />
            ))}
          </tr>
        </thead>

        <tbody>
          {rows.map((row) => (
            <TableRow
              key={row.territory.code}
              row={row}
              lines={lines}
              subscriptions={subscriptions}
              isSelected={selected.has(row.territory.code)}
              onToggleRow={onToggleRow}
              onCoefficientChange={onCoefficientChange}
              onOpenEditor={openEditor}
            />
          ))}
        </tbody>
      </table>

      {rows.length === 0 ? (
        <p className="px-4 py-10 text-center text-sm text-muted-foreground">
          No territory matches the current filters.
        </p>
      ) : null}

      <PriceEditor target={editorTarget} onClose={closeEditor} />
    </div>
  );
}

const TableRow = memo(function TableRow({
  row,
  lines,
  subscriptions,
  isSelected,
  onToggleRow,
  onCoefficientChange,
  onOpenEditor,
}: {
  row: PricingRow;
  lines: PriceLine[];
  subscriptions: SubscriptionColumn[];
  isSelected: boolean;
  onToggleRow: (territoryCode: string, selected: boolean) => void;
  onCoefficientChange: (territoryCode: string, coefficient: number) => void;
  onOpenEditor: (target: PriceCellTarget) => void;
}) {
  const code = row.territory.code;

  return (
    <tr className={cn("group", isSelected ? "bg-primary/[0.06]" : "hover:bg-muted/50")}>
      <BodyCell className={cn(STICKY.select, "px-2")} sticky selected={isSelected}>
        <Checkbox
          checked={isSelected}
          onCheckedChange={(checked) => onToggleRow(code, checked === true)}
          aria-label={`Select ${row.territory.name}`}
        />
      </BodyCell>

      <BodyCell className={cn(STICKY.code, "font-mono text-xs")} sticky selected={isSelected}>
        {code}
      </BodyCell>

      <BodyCell className={cn(STICKY.name, "border-r font-medium")} sticky selected={isSelected}>
        <span className="block truncate" title={row.territory.nameRu}>
          {row.territory.name}
        </span>
      </BodyCell>

      <BodyCell className="text-xs text-muted-foreground">
        <span className="block truncate">{regionName(row.territory.region)}</span>
      </BodyCell>

      <BodyCell className="font-mono text-xs text-muted-foreground">
        {row.territory.currency}
      </BodyCell>

      <BodyCell className="text-right font-mono text-xs tabular text-muted-foreground">
        {row.fxRate === 1 ? "—" : row.fxRate.toFixed(2)}
      </BodyCell>

      <BodyCell className="text-right">
        <CoefficientInput
          value={row.coefficient}
          changed={row.coefficientChanged}
          onCommit={(next) => onCoefficientChange(code, next)}
        />
      </BodyCell>

      {subscriptions.length > 0 ? (
        <BodyCell className="py-1">
          <IntroCell
            entries={subscriptions.map((subscription) => ({
              productId: subscription.productId,
              label: subscription.label,
              offer: row.intro[subscription.productId]?.offer ?? null,
              isOverride: row.intro[subscription.productId]?.isOverride ?? false,
            }))}
          />
        </BodyCell>
      ) : null}

      {lines.map((line) => (
        <BodyCell key={line.id} className="p-0">
          <PriceCell
            cell={row.cells[line.id] ?? { current: null, saved: null, changed: false }}
            lineId={line.id}
            territoryCode={code}
            currency={row.territory.currency}
            onOpen={onOpenEditor}
          />
        </BodyCell>
      ))}
    </tr>
  );
});

function HeaderCell({
  children,
  className,
  sticky = false,
}: {
  children?: React.ReactNode;
  className?: string;
  sticky?: boolean;
}) {
  return (
    <th
      className={cn(
        "h-9 border-b bg-muted/70 px-3 text-left align-middle text-[11px] font-medium uppercase tracking-wide text-muted-foreground backdrop-blur-sm",
        sticky && "sticky",
        className,
      )}
    >
      {children}
    </th>
  );
}

function SortableHeader({
  label,
  sortKey,
  sort,
  onSortChange,
  className,
  align = "left",
  sticky = false,
  title,
  promotion = false,
}: {
  label: string;
  sortKey: SortKey;
  sort: SortState;
  onSortChange: (key: SortKey) => void;
  className?: string;
  align?: "left" | "right";
  sticky?: boolean;
  title?: string;
  promotion?: boolean;
}) {
  const active = sort.key === sortKey;
  const Icon = !active ? ChevronsUpDown : sort.direction === "asc" ? ArrowUp : ArrowDown;

  return (
    <HeaderCell className={className} sticky={sticky}>
      <button
        type="button"
        onClick={() => onSortChange(sortKey)}
        title={title ?? label}
        className={cn(
          "flex w-full items-center gap-1 truncate transition-colors hover:text-foreground",
          align === "right" && "justify-end",
          active && "text-foreground",
        )}
      >
        {promotion ? (
          <span className="rounded-sm bg-warning/20 px-1 text-[9px] font-semibold text-warning">
            PROMO
          </span>
        ) : null}
        <span className="truncate normal-case">{label}</span>
        <Icon className={cn("size-3 shrink-0", active ? "opacity-100" : "opacity-30")} />
      </button>
    </HeaderCell>
  );
}

function BodyCell({
  children,
  className,
  sticky = false,
  selected = false,
}: {
  children?: React.ReactNode;
  className?: string;
  sticky?: boolean;
  selected?: boolean;
}) {
  return (
    <td
      className={cn(
        "h-8 border-b px-3 align-middle",
        // Pinned cells sit above the scrolling columns, so they need an opaque
        // background that still reflects the row's selected and hover states.
        sticky && "sticky z-10 bg-background group-hover:bg-muted/50",
        sticky && selected && "bg-primary/[0.06]",
        className,
      )}
    >
      {children}
    </td>
  );
}
