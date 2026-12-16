import { defineConfig, sqlite } from "@notation/core/config";

export default defineConfig({
  app: "lambda-external",
  entry: "infra/index.ts",
  state: sqlite(),
  defaultStage: "dev",
});
