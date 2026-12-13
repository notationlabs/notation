/// <reference types="vitest" />

import { defineConfig } from "vitest/config";
import { tagOptions } from "./vitest.tags.ts";

export default defineConfig({
  resolve: { tsconfigPaths: true },
  test: {
    ...tagOptions,
    include: ["{packages,examples}/**/*.e2e.test.ts"],
    testTimeout: 300_000,
    hookTimeout: 300_000,
  },
});
