import { defineConfig, sqlite } from "@notation/core/config";

export default defineConfig({
  app: "api-gateway",
  entry: "infra/api.ts",
  state: sqlite(),
  defaultStage: "dev",
});
