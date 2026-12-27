/// <reference types="vitest" />

import { defineConfig } from "vitest/config";
import { tagOptions } from "./vitest.tags.ts";

export default defineConfig({
  test: {
    ...tagOptions,
    include: ["blood/test/**/*.test.ts"],
    globalSetup: "blood/test/helpers/setup.ts",
    testTimeout: 60_000,
    hookTimeout: 60_000,
  },
});
