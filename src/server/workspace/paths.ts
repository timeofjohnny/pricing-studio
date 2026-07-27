import path from "node:path";

/**
 * Where the studio keeps its files.
 *
 * Everything lives under the project directory so the whole workspace can be
 * version-controlled, zipped or moved as one folder. Generated state is grouped
 * under `.studio/` to keep the visible tree limited to things a person edits.
 */

export const WORKSPACE_ROOT = process.env.PRICING_STUDIO_ROOT
  ? path.resolve(process.env.PRICING_STUDIO_ROOT)
  : process.cwd();

export const paths = {
  root: WORKSPACE_ROOT,
  apps: path.join(WORKSPACE_ROOT, "apps"),
  presets: path.join(WORKSPACE_ROOT, "presets"),
  templates: path.join(WORKSPACE_ROOT, "templates"),
  assets: path.join(WORKSPACE_ROOT, "assets"),
  studio: path.join(WORKSPACE_ROOT, ".studio"),
  config: path.join(WORKSPACE_ROOT, ".studio", "config.json"),
  cache: path.join(WORKSPACE_ROOT, ".studio", "cache"),
  history: path.join(WORKSPACE_ROOT, ".studio", "history"),
  fxCache: path.join(WORKSPACE_ROOT, ".studio", "cache", "fx.json"),
  pricePointsCache: path.join(WORKSPACE_ROOT, ".studio", "cache", "price-points.json"),
} as const;

export class UnsafePathError extends Error {
  constructor(value: string) {
    super(`"${value}" is not a valid name — it may not contain path separators or be "." or ".."`);
    this.name = "UnsafePathError";
  }
}

/**
 * Guard every name that becomes a directory.
 *
 * Bundle ids and slugs arrive from forms, server actions and the CLI, and one of
 * them ends up in `fs.rm(…, { recursive: true })`. Validating at the call sites
 * means every new call site has to remember; validating here means a name that
 * could escape its parent cannot be turned into a path at all. `".."` is the
 * case that matters: it passes a plain character-class check and resolves to the
 * workspace root.
 */
function safeSegment(value: string): string {
  if (
    value.length === 0 ||
    value === "." ||
    value === ".." ||
    value.includes("/") ||
    value.includes("\\") ||
    value.includes("\0")
  ) {
    throw new UnsafePathError(value);
  }
  return value;
}

export function appDir(bundleId: string): string {
  return path.join(paths.apps, safeSegment(bundleId));
}

export function appFile(bundleId: string): string {
  return path.join(appDir(bundleId), "app.json");
}

export function presetFile(slug: string): string {
  return path.join(paths.presets, `${safeSegment(slug)}.json`);
}

export function templateFile(slug: string): string {
  return path.join(paths.templates, `${safeSegment(slug)}.json`);
}

export function historyDir(bundleId: string): string {
  return path.join(paths.history, safeSegment(bundleId));
}

/**
 * Resolve a path recorded in a document against `assets/`.
 *
 * The route that serves these is unauthenticated, so "inside the workspace" is
 * not a sufficient bound — the workspace root also holds `.env.local` with the
 * App Store Connect private key, every app document and the studio config.
 * Assets are the only thing meant to be readable over HTTP, so that is the
 * bound. Documents store paths relative to the root (`assets/paywall.png`), so
 * resolution still happens from the root and the containment check follows.
 */
export function resolveAssetPath(relativePath: string): string | null {
  const resolved = path.resolve(WORKSPACE_ROOT, relativePath);
  const assetsWithSep = paths.assets.endsWith(path.sep) ? paths.assets : paths.assets + path.sep;
  return resolved.startsWith(assetsWithSep) ? resolved : null;
}

export function toWorkspaceRelative(absolutePath: string): string {
  return path.relative(WORKSPACE_ROOT, absolutePath);
}
