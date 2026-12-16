import { defineConfig, sqlite } from "@notation/core/config";

export default defineConfig({
  app: "sqs",
  entry: "infra/orders.ts",
  state: sqlite(),
  defaultStage: "dev",
});
