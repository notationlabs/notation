import { defineConfig } from "@notation/core/config";
import { stateStore } from "@notation/cloudflare/services";
import { secrets } from "@notation/std/stateless";

export default defineConfig({
  app: "greeting-app",
  defaultStage: "e2e",
  entry: "infra/main.ts",
  state: stateStore({
    name: "greeting-app--e2e--state",
    token: new secrets.Dotenv("state", {
      config: { path: ".env", key: "NOTATION_STATE_TOKEN" },
    }),
  }),
});
