/// <reference types="vitest" />

import { configDefaults, defineConfig } from "vitest/config";
import { tagOptions } from "./vitest.tags.ts";

export default defineConfig(({ mode }) => ({
  test: {
    ...tagOptions,
    include:
      mode === "compare"
        ? ["blood/test/compare/*.test.ts"]
        : ["blood/test/**/*.test.ts"],
    exclude: [
      ...configDefaults.exclude,
      ...(mode === "compare" ? [] : ["blood/test/compare/**"]),
    ],
    globalSetup: "blood/test/helpers/setup.ts",
    testTimeout: 60_000,
    hookTimeout: 60_000,
  },
}));
