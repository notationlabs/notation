import { defineConfig, sqlite } from "@notation/core/config";

export default defineConfig({
  app: "api-gateway-authorizer",
  entry: "infra/api.ts",
  state: sqlite(),
  defaultStage: "dev",
});
