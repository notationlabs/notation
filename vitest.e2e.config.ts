/// <reference types="vitest" />

import { configDefaults, defineConfig } from "vitest/config";

// A test file named `<name>.e2e-slow.test.ts` takes minutes, for example
// because it builds and pushes images, or waits for a rollout or a
// certificate. `pok test e2e` leaves those files out.
const slow = ["{packages,examples}/**/*.e2e-slow.test.ts"];

export default defineConfig({
  resolve: { tsconfigPaths: true },
  test: {
    testTimeout: 300_000,
    hookTimeout: 300_000,
    projects: [
      {
        extends: true,
        test: {
          name: "e2e",
          include: ["{packages,examples}/**/*.e2e.test.ts"],
        },
      },
      {
        extends: true,
        test: { name: "slow", include: slow },
      },
    ],
  },
});
