import { defineCommand } from "@pokit/core";

export const command = defineCommand({
  label:
    "Compare generated deployments across the Blood and TypeScript engines",
  run: async (r) => {
    await r.exec(
      "pnpm exec vitest run --config vitest.blood.config.ts --mode compare",
    );
  },
});
