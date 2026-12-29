import { defineConfig, sqlite } from "@notation/core/config";

export default defineConfig({
  app: "orders",
  entry: "infra/main.ts",
  state: sqlite(),
  defaultStage: "dev",
});
