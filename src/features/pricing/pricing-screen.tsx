"use client";

import { useCallback, useMemo, useState } from "react";
import { FilterX, Search } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Separator } from "@/components/ui/separator";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { EmptyAppState, PageHeader } from "@/components/studio/page-header";
import { PresetPicker } from "@/features/library/preset-picker";
import { ProductStrip } from "@/features/catalog/product-strip";
import { SyncActions } from "@/features/sync/sync-dialogs";
import { TemplatePicker } from "@/features/library/template-picker";
import { CURRENCIES, REGIONS, regionName, type RegionId } from "@/core/domain/territory";
import { useStudio, useStudioActions } from "@/features/studio/provider";
import { BulkBar } from "./bulk-bar";
import { PricingTable, type SortKey, type SortState } from "./pricing-table";
import { useCoefficientBands, usePricingGrid, type PricingRow } from "./use-pricing-rows";

const ALL = "__all__";

interface Filters {
  region: string;
  currency: string;
  query: string;
  onlyChanged: boolean;
  onlyPinned: boolean;
}

const EMPTY_FILTERS: Filters = {
  region: ALL,
  currency: ALL,
  query: "",
  onlyChanged: false,
  onlyPinned: false,
};

export function PricingScreen() {
  const draft = useStudio((state) => state.draft);
  const { setCoefficient } = useStudioActions();
  const grid = usePricingGrid();
  const bands = useCoefficientBands(draft);

  const [filters, setFilters] = useState<Filters>(EMPTY_FILTERS);
  const [sort, setSort] = useState<SortState>({ key: "name", direction: "asc" });
  const [selected, setSelected] = useState<ReadonlySet<string>>(() => new Set());

  const subscriptions = useMemo(
    () =>
      (draft?.products ?? [])
        .filter((product) => product.kind === "subscription")
        // The last id segment ("weekly", "yearly") identifies the product in a
        // narrow column far better than a reference name, which is usually the
        // same brand word repeated across the group.
        .map((product) => ({
          productId: product.productId,
          label: product.productId.split(".").pop() ?? product.productId,
        })),
    [draft],
  );

  const rows = useMemo(
    () => sortRows(filterRows(grid.rows, filters), sort),
    [grid.rows, filters, sort],
  );

  const toggleRow = useCallback((code: string, isSelected: boolean) => {
    setSelected((current) => {
      const next = new Set(current);
      if (isSelected) next.add(code);
      else next.delete(code);
      return next;
    });
  }, []);

  const toggleAll = useCallback(
    (isSelected: boolean) =>
      setSelected(isSelected ? new Set(rows.map((row) => row.territory.code)) : new Set()),
    [rows],
  );

  if (!draft) {
    return (
      <EmptyAppState message="Create an app or pull one from App Store Connect to start pricing." />
    );
  }

  const filtersActive =
    filters.region !== ALL ||
    filters.currency !== ALL ||
    filters.query.length > 0 ||
    filters.onlyChanged ||
    filters.onlyPinned;

  const toggleSort = (key: SortKey) =>
    setSort((current) =>
      current.key === key
        ? { key, direction: current.direction === "asc" ? "desc" : "asc" }
        : { key, direction: "asc" },
    );

  return (
    <div className="flex h-[calc(100svh-3.5rem)] flex-col">
      <PageHeader
        title="Pricing"
        description={
          <>
            {grid.rows.length} territories · {grid.lines.length} price{" "}
            {grid.lines.length === 1 ? "column" : "columns"}
            {grid.unpriced > 0 ? (
              <>
                {" · "}
                <span className="text-warning">
                  {grid.unpriced} without a coefficient
                </span>
              </>
            ) : null}
          </>
        }
        actions={
          <>
            <TemplatePicker />
            <PresetPicker />
            <Separator orientation="vertical" className="mx-1 h-6" />
            <SyncActions />
          </>
        }
      />

      <ProductStrip />

      <div className="flex flex-wrap items-center gap-2 border-y bg-muted/30 px-6 py-2">
        <div className="relative">
          <Search className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-muted-foreground" />
          <Input
            value={filters.query}
            onChange={(event) => setFilters((f) => ({ ...f, query: event.target.value }))}
            placeholder="Search territory or code"
            className="h-8 w-56 pl-8 text-xs"
          />
        </div>

        <Select
          value={filters.region}
          onValueChange={(value) => setFilters((f) => ({ ...f, region: value }))}
        >
          <SelectTrigger className="h-8 w-52 text-xs">
            <SelectValue placeholder="Region" />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value={ALL}>All regions</SelectItem>
            {REGIONS.map((region) => (
              <SelectItem key={region.id} value={region.id}>
                {region.name}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>

        <Select
          value={filters.currency}
          onValueChange={(value) => setFilters((f) => ({ ...f, currency: value }))}
        >
          <SelectTrigger className="h-8 w-32 text-xs">
            <SelectValue placeholder="Currency" />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value={ALL}>All currencies</SelectItem>
            {CURRENCIES.map((currency) => (
              <SelectItem key={currency} value={currency}>
                {currency}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>

        <Button
          variant={filters.onlyChanged ? "secondary" : "ghost"}
          size="sm"
          className="h-8 text-xs"
          onClick={() => setFilters((f) => ({ ...f, onlyChanged: !f.onlyChanged }))}
        >
          Unsaved only
        </Button>

        <Button
          variant={filters.onlyPinned ? "secondary" : "ghost"}
          size="sm"
          className="h-8 text-xs"
          onClick={() => setFilters((f) => ({ ...f, onlyPinned: !f.onlyPinned }))}
        >
          Pinned prices
        </Button>

        {filtersActive ? (
          <Button
            variant="ghost"
            size="sm"
            className="h-8 text-xs text-muted-foreground"
            onClick={() => setFilters(EMPTY_FILTERS)}
          >
            <FilterX className="size-3.5" />
            Clear
          </Button>
        ) : null}

        <Badge variant="secondary" className="ml-auto tabular">
          {rows.length} of {grid.rows.length}
        </Badge>
      </div>

      <div className="relative min-h-0 flex-1">
        <PricingTable
          rows={rows}
          lines={grid.lines}
          subscriptions={subscriptions}
          selected={selected}
          sort={sort}
          onSortChange={toggleSort}
          onToggleRow={toggleRow}
          onToggleAll={toggleAll}
          onCoefficientChange={setCoefficient}
        />

        <BulkBar
          selected={[...selected]}
          bands={bands}
          onClear={() => setSelected(new Set())}
        />
      </div>
    </div>
  );
}

function filterRows(rows: PricingRow[], filters: Filters): PricingRow[] {
  const query = filters.query.trim().toLowerCase();

  return rows.filter((row) => {
    if (filters.region !== ALL && row.territory.region !== (filters.region as RegionId)) return false;
    if (filters.currency !== ALL && row.territory.currency !== filters.currency) return false;

    if (query) {
      const haystack = `${row.territory.code} ${row.territory.name} ${row.territory.nameRu} ${row.territory.iso2}`;
      if (!haystack.toLowerCase().includes(query)) return false;
    }

    if (filters.onlyChanged) {
      const cellChanged = Object.values(row.cells).some((cell) => cell.changed);
      if (!row.coefficientChanged && !cellChanged) return false;
    }

    if (filters.onlyPinned) {
      const pinned = Object.values(row.cells).some((cell) => cell.current?.source === "override");
      if (!pinned) return false;
    }

    return true;
  });
}

function sortRows(rows: PricingRow[], sort: SortState): PricingRow[] {
  const direction = sort.direction === "asc" ? 1 : -1;

  const value = (row: PricingRow): string | number => {
    if (sort.key.startsWith("line:")) {
      return row.cells[sort.key.slice("line:".length)]?.current?.usd ?? -1;
    }
    switch (sort.key) {
      case "region":
        return regionName(row.territory.region);
      case "code":
        return row.territory.code;
      case "currency":
        return row.territory.currency;
      case "fx":
        return row.fxRate;
      case "coefficient":
        return row.coefficient ?? -1;
      case "name":
      default:
        return row.territory.name;
    }
  };

  return [...rows].sort((a, b) => {
    const left = value(a);
    const right = value(b);
    if (typeof left === "number" && typeof right === "number") return (left - right) * direction;
    return String(left).localeCompare(String(right)) * direction;
  });
}
