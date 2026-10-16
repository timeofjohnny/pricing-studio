#!/usr/bin/env tsx
/**
 * Command line access to the same operations the studio UI performs.
 *
 * Useful for scripting and CI: a release pipeline can push pricing without
 * opening a browser, and `migrate` converts a 1.x workspace in place.
 */

import "./env";
import { migrateCommand } from "./commands/migrate";
import { pullCommand } from "./commands/pull";
import { pushCommand } from "./commands/push";
import { syncCommand } from "./commands/sync";
import { listCommand } from "./commands/list";
import { fail, heading } from "./output";

const COMMANDS: Record<string, { run: (args: string[]) => Promise<void>; summary: string }> = {
  migrate: { run: migrateCommand, summary: "Convert a 1.x workspace to the current format" },
  pull: { run: pullCommand, summary: "Pull an app's catalog from App Store Connect" },
  push: { run: pushCommand, summary: "Push the active app to App Store Connect" },
  "sync-price-points": {
    run: (args) => syncCommand(["price-points", ...args]),
    summary: "Refresh Apple's price-point ladder",
  },
  "sync-fx": { run: (args) => syncCommand(["fx", ...args]), summary: "Refresh exchange rates" },
  "sync-ppp": {
    run: (args) => syncCommand(["ppp", ...args]),
    summary: "Rebuild the World Bank PPP preset",
  },
  "sync-bigmac": {
    run: (args) => syncCommand(["bigmac", ...args]),
    summary: "Rebuild the Big Mac index preset",
  },
  list: { run: listCommand, summary: "Show apps, presets and templates in this workspace" },
};

function usage(): void {
  heading("Pricing Studio");
  console.log("Usage: npm run cli -- <command> [options]\n");
  for (const [name, command] of Object.entries(COMMANDS)) {
    console.log(`  ${name.padEnd(20)} ${command.summary}`);
  }
  console.log("\nRun the web studio with: npm run dev\n");
}

async function main(): Promise<void> {
  const [name, ...args] = process.argv.slice(2);

  if (!name || name === "help" || name === "--help") {
    usage();
    return;
  }

  const command = COMMANDS[name];
  if (!command) {
    usage();
    fail(`Unknown command: ${name}`);
  }

  await command.run(args);
}

main().catch((error: unknown) => {
  fail(error instanceof Error ? error.message : String(error));
});
