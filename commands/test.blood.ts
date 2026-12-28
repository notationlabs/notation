import { defineCommand } from "@pokit/core";

export const command = defineCommand({
  label: "Run the built Blood CLI against a fake cloud",
  run: async (r) => {
    await r.exec("pnpm exec vitest run --config vitest.blood.config.ts");
  },
});
