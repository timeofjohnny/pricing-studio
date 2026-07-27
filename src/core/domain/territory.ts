import catalog from "../../../data/territories.json";

export type RegionId =
  | "us_canada"
  | "europe"
  | "africa_middle_east_india"
  | "latin_america_caribbean"
  | "asia_pacific";

export interface Territory {
  /** ISO 3166-1 alpha-3 — the identifier App Store Connect uses for territories. */
  readonly code: string;
  readonly iso2: string;
  readonly name: string;
  readonly nameRu: string;
  readonly currency: string;
  readonly region: RegionId;
}

export interface Region {
  readonly id: RegionId;
  readonly name: string;
}

export const REGIONS: readonly Region[] = catalog.regions as readonly Region[];
export const TERRITORIES: readonly Territory[] = catalog.territories as readonly Territory[];

const BY_CODE = new Map(TERRITORIES.map((t) => [t.code, t]));
export function getTerritory(code: string): Territory | undefined {
  return BY_CODE.get(code);
}

export function regionName(region: RegionId): string {
  return REGIONS.find((r) => r.id === region)?.name ?? region;
}

/** All distinct currencies in the catalog, sorted — used to populate filters. */
export const CURRENCIES: readonly string[] = [
  ...new Set(TERRITORIES.map((t) => t.currency)),
].sort();
