import { defineConfig } from "vitest/config";
import { tagOptions } from "./vitest.tags.ts";

export default defineConfig({
  test: {
    ...tagOptions,
    include:
      process.env.NOTATION_BLOOD_E2E === "live"
        ? ["blood/live/*.e2e.test.ts"]
        : ["blood/test/live.test.ts"],
    globalSetup: "blood/test/helpers/setup-live.ts",
    fileParallelism: false,
    testTimeout: 600_000,
    hookTimeout: 300_000,
  },
});
