/// <reference types="vitest" />

import { configDefaults, defineConfig } from "vitest/config";

export default defineConfig({
  resolve: { tsconfigPaths: true },
  test: {
    // Opt in to the workspace source dirs so stray trees (e.g. .claude/worktrees) are ignored.
    include: ["{packages,examples}/**/*.{test,spec}.?(c|m)[jt]s?(x)"],
    // End-to-end tests deploy to real provider accounts. `pok test e2e` and
    // `pok test e2e-slow` run them.
    // The codegen templates are copied into a provider package and run
    // there.
    exclude: [
      ...configDefaults.exclude,
      "**/*.e2e.test.ts",
      "packages/codegen/templates/**",
    ],
    // The AWS provider requires a region to construct its clients, which the
    // unit tests mock. Some tests expect ARNs in this region.
    env: { AWS_REGION: "us-west-2" },
  },
});
