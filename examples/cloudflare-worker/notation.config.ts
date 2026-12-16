import { defineConfig, sqlite } from "@notation/core/config";

export default defineConfig({
  app: "cloudflare-worker",
  entry: "infra/main.ts",
  state: sqlite(),
  defaultStage: "dev",
});
