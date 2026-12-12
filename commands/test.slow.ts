import { defineCommand } from "@pokit/core";
import { runE2e } from "./_lib/e2e";
import { runSlowLocal } from "./_lib/slow";

export const command = defineCommand({
  label: "Run the slow tests, and then the slow end-to-end tests",
  run: async (r) => {
    await runSlowLocal();
    await runE2e(r, "test:e2e:slow");
  },
});
