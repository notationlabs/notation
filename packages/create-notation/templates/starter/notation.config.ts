import * as cloudflare from "@notation/cloudflare/services";
import { defineConfig } from "@notation/core/config";

export default defineConfig({
  app: "notation-starter",
  entry: "infra/api.ts",
  state: cloudflare.stateStore({ name: "notation-starter-state" }),
  defaultStage: "dev",
});
