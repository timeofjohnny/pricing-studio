import next from "eslint-config-next";

const config = [
  ...next,
  {
    ignores: [
      ".next/**",
      "node_modules/**",
      // Workspace data, not source.
      "apps/**",
      "assets/**",
      "presets/**",
      "templates/**",
      "data/**",
      ".studio/**",
    ],
  },
  {
    // Attach to the same config object that owns the plugin, and allow the
    // underscore convention for deliberately unused bindings.
    files: ["**/*.ts", "**/*.tsx"],
    plugins: next.find((entry) => entry.name === "next/typescript")?.plugins,
    rules: {
      "@typescript-eslint/no-unused-vars": [
        "error",
        { argsIgnorePattern: "^_", varsIgnorePattern: "^_" },
      ],
    },
  },
];

export default config;
