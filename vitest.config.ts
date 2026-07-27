import path from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

const root = path.dirname(fileURLToPath(import.meta.url));

export default defineConfig({
  resolve: {
    alias: { "@": path.join(root, "src") },
  },
  test: {
    environment: "node",
    // Every file gets its own worker, so the per-file temporary workspace the
    // setup creates cannot leak between tests.
    isolate: true,
    setupFiles: [path.join(root, "src/test/setup.ts")],
    include: ["src/**/*.test.ts", "cli/**/*.test.ts"],
  },
});
