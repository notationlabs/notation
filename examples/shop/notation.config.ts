import { defineConfig, sqlite } from "@notation/core/config";

export default defineConfig({
  app: "shop",
  entry: "infra/shop.ts",
  state: sqlite(),
  defaultStage: "dev",
});
