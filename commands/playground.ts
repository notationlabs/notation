import { defineCommand } from "@pokit/core";

export const command = defineCommand({
  label: "Serve the Blood playground",
  run: async (r) => {
    await r.exec("node blood/playground/server.mjs");
  },
});
