import { fxRatesSchema, type FxRates } from "../domain/schema";

/**
 * Daily exchange rates from fawazahmed0/exchange-api (public, no key required).
 * Two mirrors are tried because the CDN occasionally serves a stale 404.
 */
const ENDPOINTS = [
  "https://cdn.jsdelivr.net/npm/@fawazahmed0/currency-api@latest/v1/currencies/eur.json",
  "https://latest.currency-api.pages.dev/v1/currencies/eur.json",
];

export async function fetchFxRates(): Promise<FxRates> {
  const failures: string[] = [];

  for (const url of ENDPOINTS) {
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(30_000) });
      if (!response.ok) {
        failures.push(`${new URL(url).host}: HTTP ${response.status}`);
        continue;
      }
      const payload = (await response.json()) as { date?: string; eur?: Record<string, number> };
      const rates: Record<string, number> = { EUR: 1 };
      for (const [code, value] of Object.entries(payload.eur ?? {})) {
        if (typeof value === "number" && value > 0) rates[code.toUpperCase()] = value;
      }
      if (Object.keys(rates).length < 10) {
        failures.push(`${new URL(url).host}: response had too few rates`);
        continue;
      }
      return fxRatesSchema.parse({
        fetchedAt: new Date().toISOString(),
        date: payload.date ?? new Date().toISOString().slice(0, 10),
        base: "EUR",
        rates,
      });
    } catch (error) {
      failures.push(`${new URL(url).host}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  throw new Error(`Could not fetch exchange rates — ${failures.join("; ")}`);
}
