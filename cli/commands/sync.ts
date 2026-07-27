import { presetSchema } from "@/core/domain/schema";
import {
  composeCoefficients,
  fetchBigMacIndex,
  fetchFallbackTiers,
  fetchWorldBankPpp,
} from "@/core/sources/purchasing-power";
import { refreshFxRates, refreshPricePoints } from "@/server/repositories/cache-repository";
import { writePreset } from "@/server/repositories/preset-repository";
import { dim, fail, heading, info, parseFlags, success } from "../output";

/** Refresh the reference data and rebuild data-driven presets. */
export async function syncCommand(args: string[]): Promise<void> {
  const [target, ...rest] = args;
  const flags = parseFlags(rest);

  switch (target) {
    case "fx": {
      heading("Refreshing exchange rates");
      const rates = await refreshFxRates();
      success(`${Object.keys(rates.rates).length} currencies · snapshot ${rates.date}`);
      return;
    }

    case "price-points": {
      heading("Syncing Apple's price points");
      info("Apple exposes these one currency at a time — this takes about a minute.");
      const catalog = await refreshPricePoints((message) => console.log(dim(`    ${message}`)));
      const points = Object.values(catalog.byCurrency).reduce((sum, list) => sum + list.length, 0);
      success(
        `${Object.keys(catalog.byCurrency).length} currencies · ${points.toLocaleString("en-US")} price points`,
      );
      return;
    }

    case "ppp":
    case "bigmac": {
      const isBigMac = target === "bigmac";
      const slug =
        typeof flags.slug === "string" ? flags.slug : isBigMac ? "big-mac-hybrid" : "world-bank-ppp";
      const name =
        typeof flags.name === "string" ? flags.name : isBigMac ? "Big Mac index" : "World Bank PPP";

      heading(`Building preset "${name}"`);
      const fallback = await fetchFallbackTiers();
      const worldBank = await fetchWorldBankPpp();
      info(`World Bank: ${Object.keys(worldBank.coefficients).length} economies (${worldBank.snapshot})`);

      const sources = isBigMac
        ? [await fetchBigMacIndex(), worldBank, fallback]
        : [worldBank, fallback];
      if (isBigMac) {
        info(`Big Mac: ${Object.keys(sources[0]!.coefficients).length} economies (${sources[0]!.snapshot})`);
      }

      const { coefficients, coverage } = composeCoefficients(sources, fallback.defaultCoefficient);
      const breakdown = sources
        .map((source) => `${source.label}: ${coverage.bySource[source.id] ?? 0}`)
        .concat(`flat ${fallback.defaultCoefficient}: ${coverage.bySource.default ?? 0}`)
        .join(", ");

      const preset = await writePreset(
        presetSchema.parse({
          schemaVersion: 2,
          slug,
          name,
          description: `Built ${new Date().toISOString().slice(0, 10)} — ${breakdown}`,
          coefficients,
          origin: {
            kind: isBigMac ? "big-mac" : "worldbank-ppp",
            generatedAt: new Date().toISOString(),
          },
        }),
      );

      success(`presets/${preset.slug}.json — ${coverage.total} territories (${breakdown})`);
      return;
    }

    default:
      fail(`Unknown sync target: ${target ?? "(none)"}. Use fx, price-points, ppp or bigmac.`);
  }
}
