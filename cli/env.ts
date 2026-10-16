import { existsSync } from "node:fs";
import path from "node:path";

import { WORKSPACE_ROOT } from "@/server/workspace/paths";

/**
 * Load `.env.local` the way `next dev` does for the studio.
 *
 * The CLI runs under plain Node, which reads no env files on its own, so
 * credentials kept in `.env.local` were visible to the UI but not to `pull` or
 * `push`. Variables already set in the environment win, as with Next.js.
 *
 * Imported first by `index.ts` so the values are in place before any command
 * module is evaluated.
 */
const envFile = path.join(WORKSPACE_ROOT, ".env.local");
if (existsSync(envFile)) process.loadEnvFile(envFile);
