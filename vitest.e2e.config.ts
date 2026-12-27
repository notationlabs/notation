/// <reference types="vitest" />

import { defineConfig } from "vitest/config";
import { tagOptions } from "./vitest.tags.ts";

export default defineConfig({
  resolve: { tsconfigPaths: true },
  test: {
    ...tagOptions,
    // Matches in the whole repository, and in the folder that a package's
    // script passes as `--dir`. A script can't pass its folder as a filter,
    // because Vitest runs the files that match any of the filters.
    include: ["**/*.e2e.test.ts"],
    testTimeout: 300_000,
    hookTimeout: 300_000,
  },
});
