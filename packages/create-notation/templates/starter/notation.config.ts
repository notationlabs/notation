import { defineConfig, sqlite } from "@notation/core/config";

export default defineConfig({
  app: "notation-starter",
  entry: "infra/api.ts",
  state: sqlite(),
  defaultStage: "dev",
});
