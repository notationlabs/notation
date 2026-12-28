import { defineCommand } from "@pokit/core";

export const command = defineCommand({
  label: "Run the slow tests of the built Blood CLI",
  run: async (r) => {
    await r.exec(
      "pnpm exec vitest run --config vitest.blood.config.ts --tags-filter slow",
    );
  },
});
