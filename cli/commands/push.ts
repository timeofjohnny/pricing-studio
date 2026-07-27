import { PUSH_CATEGORIES, PUSH_CATEGORY_LABELS, type PushCategory } from "@/core/asc/contract";
import { readConfig } from "@/server/repositories/config-repository";
import { planPush, runPush } from "@/server/services/sync-service";
import { dim, fail, green, heading, info, parseFlags, positional, red, success, warn, yellow } from "../output";

/**
 * `push [bundleId]` — apply the workspace's catalog to App Store Connect.
 *
 * Defaults to a plan: writing to Apple from a script should be a deliberate
 * `--apply`, not the thing that happens when a command is run by accident.
 */
export async function pushCommand(args: string[]): Promise<void> {
  const flags = parseFlags(args);
  const [explicitBundle] = positional(args);

  const bundleId = explicitBundle ?? (await readConfig()).activeAppId;
  if (!bundleId) fail("No app selected. Pass a bundle id, or open one in the studio first.");

  const skip = parseSkip(flags.skip);

  heading(`Plan for ${bundleId}`);
  const plan = await planPush(bundleId);

  let total = 0;
  for (const category of PUSH_CATEGORIES) {
    const ops = plan[category].ops;
    total += ops.length;
    const skipped = skip.includes(category);
    const label = PUSH_CATEGORY_LABELS[category];

    if (ops.length === 0) {
      console.log(`  ${dim(`${label}: nothing to do`)}`);
      continue;
    }

    const deletions = ops.filter((op) => op.kind === "delete").length;
    const blocked = ops.filter((op) => op.kind === "blocked").length;
    const detail = [
      `${ops.length} operation${ops.length === 1 ? "" : "s"}`,
      deletions > 0 ? red(`${deletions} delete`) : null,
      blocked > 0 ? red(`${blocked} blocked`) : null,
      skipped ? yellow("skipped") : null,
    ]
      .filter(Boolean)
      .join(" · ");

    console.log(`  ${label}: ${detail}`);
    for (const op of ops.filter((entry) => entry.kind === "blocked")) {
      warn(`    ${op.target} — ${op.detail}`);
    }
  }

  if (total === 0) {
    success("Nothing to push.");
    return;
  }

  if (!flags.apply) {
    info("This was a plan. Re-run with --apply to write to App Store Connect.");
    return;
  }

  heading(`Pushing ${bundleId}`);
  const summary = await runPush({
    bundleId,
    skip,
    report: (event) => {
      const scope = event.scope ? dim(`${event.scope} `) : "";
      const prefix =
        event.level === "error"
          ? red("✗")
          : event.level === "warning"
            ? yellow("!")
            : event.level === "success"
              ? green("✓")
              : dim("›");
      console.log(`  ${prefix} ${scope}${event.message}`);
    },
  });

  if (summary.ok) {
    success(`Push complete — ${summary.warnings} warning(s)`);
  } else {
    fail(`Push finished with ${summary.errors} error(s)`);
  }
}

function parseSkip(value: string | boolean | undefined): PushCategory[] {
  if (typeof value !== "string") return [];
  const requested = value
    .split(",")
    .map((entry) => entry.trim())
    .filter(Boolean);

  const invalid = requested.filter(
    (entry) => !(PUSH_CATEGORIES as readonly string[]).includes(entry),
  );
  if (invalid.length > 0) {
    fail(
      `Unknown push category: ${invalid.join(", ")}. Valid values: ${PUSH_CATEGORIES.join(", ")}`,
    );
  }
  return requested as PushCategory[];
}
