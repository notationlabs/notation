import { defineConfig, sqlite } from "@notation/core/config";

export default defineConfig({
  app: "event-bridge",
  entry: "infra/index.ts",
  state: sqlite(),
  defaultStage: "dev",
});
