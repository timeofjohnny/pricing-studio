import { listRemoteApps, createAppFromPull, previewPull } from "@/server/services/sync-service";
import { saveApp } from "@/server/services/app-service";
import { fail, heading, info, parseFlags, positional, success, warn } from "../output";

/**
 * `pull <ascAppId>` — read a catalog from App Store Connect into the workspace.
 * Without an id it lists the apps the credentials can see.
 */
export async function pullCommand(args: string[]): Promise<void> {
  const flags = parseFlags(args);
  const [ascAppId] = positional(args);

  if (!ascAppId) {
    heading("Apps visible to these credentials");
    const apps = await listRemoteApps();
    if (apps.length === 0) fail("No apps found. Check the API key's access.");
    for (const app of apps) {
      console.log(`  ${app.appId.padEnd(12)} ${app.bundleId.padEnd(36)} ${app.name}`);
    }
    console.log("\nRun: npm run pull -- <app id>\n");
    return;
  }

  const bundleId = typeof flags.bundle === "string" ? flags.bundle : undefined;

  heading(`Pulling ${ascAppId}`);
  const preview = await previewPull({ ascAppId, bundleId });

  info(
    `${preview.summary.products} products · ${preview.summary.groups} groups · ` +
      `${preview.summary.derivedCoefficients} coefficients derived · ${preview.summary.overridesKept} prices pinned`,
  );

  for (const warning of preview.warnings) warn(warning);

  if (preview.diff.isEmpty && !preview.summary.createsApp) {
    success("The workspace already matches App Store Connect. Nothing to do.");
    return;
  }

  for (const product of preview.diff.added) success(`+ ${product.productId}`);
  for (const product of preview.diff.removed) warn(`- ${product.productId} (only in the workspace)`);
  for (const product of preview.diff.changed) {
    info(`~ ${product.productId}: ${product.changes.map((c) => c.field).join(", ")}`);
  }

  if (flags["dry-run"]) {
    info("Dry run — nothing was written.");
    return;
  }

  // The UI hands a pull to the editor for review; a CLI run has no editor, so it
  // saves — which snapshots first, exactly like any other save. The document is
  // the one described above, not a second read of the same catalog.
  const saved = preview.summary.createsApp
    ? await createAppFromPull(preview.document)
    : await saveApp({ document: preview.document });

  success(
    `Wrote apps/${saved.bundleId}/app.json — ${saved.products.length} products, ` +
      `${Object.keys(saved.pricing.coefficients).length} territories`,
  );
}
