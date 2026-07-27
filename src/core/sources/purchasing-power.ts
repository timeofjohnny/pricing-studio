import { TERRITORIES } from "../domain/territory";

/**
 * Public datasets that express how much a dollar is worth locally. Each source
 * produces a per-territory coefficient: 1.0 means "charge the US price", 0.4
 * means "charge 40% of it".
 */

export interface CoefficientSource {
  readonly id: string;
  readonly label: string;
  readonly description: string;
  readonly snapshot: string;
  readonly coefficients: Record<string, number>;
}

/* -------------------------------------------------------------------------- */
/* World Bank purchasing power parity                                          */
/* -------------------------------------------------------------------------- */

const PPP_INDICATOR = "PA.NUS.PPP";
/** Official exchange rate, local currency units per USD. */
const FX_INDICATOR = "PA.NUS.FCRF";
const CANDIDATE_YEARS = ["2025", "2024", "2023", "2022", "2021"];

interface WorldBankRow {
  countryiso3code?: string;
  value?: number | null;
  date?: string;
}

async function fetchWorldBankIndicator(
  indicator: string,
  year: string,
): Promise<Map<string, number>> {
  const url = `https://api.worldbank.org/v2/country/all/indicator/${indicator}?format=json&date=${year}&per_page=400`;
  const response = await fetch(url, { signal: AbortSignal.timeout(30_000) });
  if (!response.ok) throw new Error(`World Bank ${indicator} ${year} → HTTP ${response.status}`);

  const payload = (await response.json()) as [unknown, WorldBankRow[] | null];
  const rows = payload[1] ?? [];
  const out = new Map<string, number>();
  for (const row of rows) {
    if (row.value == null || !row.countryiso3code) continue;
    out.set(row.countryiso3code, row.value);
  }
  return out;
}

/** The World Bank lags a year or two; walk back until a year has data. */
async function fetchLatestIndicator(
  indicator: string,
): Promise<{ year: string; values: Map<string, number> }> {
  for (const year of CANDIDATE_YEARS) {
    const values = await fetchWorldBankIndicator(indicator, year);
    if (values.size > 0) return { year, values };
  }
  throw new Error(`World Bank has no recent data for ${indicator}`);
}

/**
 * coefficient = PPP conversion factor ÷ nominal exchange rate.
 *
 * If $1 of local purchasing power costs 30 LCU while the market rate is 90
 * LCU/USD, locals reach the same purchasing power at a third of the US price.
 */
export async function fetchWorldBankPpp(): Promise<CoefficientSource> {
  const [ppp, fx] = await Promise.all([
    fetchLatestIndicator(PPP_INDICATOR),
    fetchLatestIndicator(FX_INDICATOR),
  ]);

  const coefficients: Record<string, number> = {};
  for (const [iso3, pppValue] of ppp.values) {
    const fxValue = fx.values.get(iso3);
    if (!fxValue || fxValue <= 0 || !Number.isFinite(pppValue)) continue;
    const coefficient = pppValue / fxValue;
    if (!Number.isFinite(coefficient) || coefficient <= 0) continue;
    coefficients[iso3] = Number(coefficient.toFixed(3));
  }

  return {
    id: "worldbank-ppp",
    label: "World Bank PPP",
    description: `PA.NUS.PPP ÷ PA.NUS.FCRF (${ppp.year})`,
    snapshot: ppp.year,
    coefficients,
  };
}

/* -------------------------------------------------------------------------- */
/* Big Mac index                                                               */
/* -------------------------------------------------------------------------- */

const BIG_MAC_CSV =
  "https://raw.githubusercontent.com/TheEconomist/big-mac-data/master/output-data/big-mac-full-index.csv";

function parseCsv(text: string): Array<Record<string, string>> {
  const lines = text.trim().split(/\r?\n/);
  const header = lines[0]?.split(",") ?? [];
  const rows: Array<Record<string, string>> = [];
  for (let i = 1; i < lines.length; i++) {
    const cells = lines[i]!.split(",");
    if (cells.length !== header.length) continue;
    const row: Record<string, string> = {};
    header.forEach((key, index) => {
      row[key] = cells[index] ?? "";
    });
    rows.push(row);
  }
  return rows;
}

/**
 * The same burger everywhere, so its price ratio against the US is an implied
 * purchasing-power ratio. The dataset's `dollar_price` column has already been
 * converted at the nominal exchange rate.
 */
export async function fetchBigMacIndex(): Promise<CoefficientSource> {
  const response = await fetch(BIG_MAC_CSV, { signal: AbortSignal.timeout(30_000) });
  if (!response.ok) throw new Error(`Big Mac index → HTTP ${response.status}`);

  const rows = parseCsv(await response.text());
  const dates = [...new Set(rows.map((r) => r.date ?? ""))].sort();
  const latest = dates[dates.length - 1];
  if (!latest) throw new Error("Big Mac index has no dated rows");

  const latestRows = rows.filter((r) => r.date === latest);
  const usa = latestRows.find((r) => r.iso_a3 === "USA");
  const usPrice = Number.parseFloat(usa?.dollar_price ?? "");
  if (!Number.isFinite(usPrice) || usPrice <= 0) {
    throw new Error("Big Mac index is missing a usable USA baseline");
  }

  const coefficients: Record<string, number> = {};
  for (const row of latestRows) {
    const iso3 = row.iso_a3;
    const dollarPrice = Number.parseFloat(row.dollar_price ?? "");
    if (!iso3 || !Number.isFinite(dollarPrice) || dollarPrice <= 0) continue;
    coefficients[iso3] = Number((dollarPrice / usPrice).toFixed(3));
  }

  return {
    id: "big-mac",
    label: "Big Mac index",
    description: `The Economist big-mac-data, snapshot ${latest}`,
    snapshot: latest,
    coefficients,
  };
}

/* -------------------------------------------------------------------------- */
/* Community fallback table                                                    */
/* -------------------------------------------------------------------------- */

const FALLBACK_SOURCE = "https://raw.githubusercontent.com/iosdevmax/ppp-pricing/main/ppp_tiers.json";

/**
 * Curated tiers covering territories the World Bank omits: microstates,
 * sanctioned economies, and Taiwan.
 */
export async function fetchFallbackTiers(): Promise<CoefficientSource & { defaultCoefficient: number }> {
  const response = await fetch(FALLBACK_SOURCE, { signal: AbortSignal.timeout(30_000) });
  if (!response.ok) throw new Error(`Fallback tier table → HTTP ${response.status}`);

  const payload = (await response.json()) as {
    _default_coefficient?: number;
    tiers?: Record<string, { countries?: string[] }>;
  };

  const iso2ToIso3 = new Map(TERRITORIES.map((t) => [t.iso2, t.code]));
  const coefficients: Record<string, number> = {};
  for (const [tier, info] of Object.entries(payload.tiers ?? {})) {
    const coefficient = Number.parseFloat(tier);
    if (!Number.isFinite(coefficient) || coefficient <= 0) continue;
    for (const iso2 of info.countries ?? []) {
      const iso3 = iso2ToIso3.get(iso2);
      if (iso3) coefficients[iso3] = coefficient;
    }
  }

  return {
    id: "fallback",
    label: "Community fallback tiers",
    description: "iosdevmax/ppp-pricing curated tiers",
    snapshot: new Date().toISOString().slice(0, 10),
    coefficients,
    defaultCoefficient: payload._default_coefficient ?? 0.6,
  };
}

/* -------------------------------------------------------------------------- */
/* Composition                                                                 */
/* -------------------------------------------------------------------------- */

export interface CoverageReport {
  readonly total: number;
  readonly bySource: Record<string, number>;
}

/**
 * Build a full 175-territory coefficient map by walking the sources in order of
 * preference and filling whatever remains with a flat default. Every territory
 * gets a value — a preset with holes would silently drop countries on push.
 */
export function composeCoefficients(
  sources: readonly CoefficientSource[],
  defaultCoefficient: number,
): { coefficients: Record<string, number>; coverage: CoverageReport } {
  const coefficients: Record<string, number> = {};
  const bySource: Record<string, number> = { default: 0 };

  for (const territory of TERRITORIES) {
    let assigned = false;
    for (const source of sources) {
      const value = source.coefficients[territory.code];
      if (typeof value === "number" && value > 0) {
        coefficients[territory.code] = value;
        bySource[source.id] = (bySource[source.id] ?? 0) + 1;
        assigned = true;
        break;
      }
    }
    if (!assigned) {
      coefficients[territory.code] = defaultCoefficient;
      bySource.default = (bySource.default ?? 0) + 1;
    }
  }

  return { coefficients, coverage: { total: TERRITORIES.length, bySource } };
}
