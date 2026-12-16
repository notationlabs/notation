import { defineConfig } from "@notation/core/config";
import { stateStore } from "@notation/cloudflare/services";

export default defineConfig({
  app: "greeting-app",
  defaultStage: "e2e",
  entry: "infra/main.ts",
  state: stateStore({ name: "greeting-app--e2e--state" }),
});
