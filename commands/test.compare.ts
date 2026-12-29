import { defineCommand } from "@pokit/core";

export const command = defineCommand({
  label: "Compare deployments across Blood and TypeScript",
  run: async (r) => {
    await r.exec(
      "pnpm exec vitest run --config vitest.blood.config.ts --mode compare",
    );
  },
});
