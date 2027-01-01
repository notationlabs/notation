import { existsSync, globSync } from "node:fs";
import { defineConfig } from "tsdown";

// Only an optional service has a client of its own. Each is an entry, so that
// @notation/aws/resources never loads it. A service without resources yet has
// no index.
const optionalServices = globSync("src/resources/*/client.ts")
  .map((client) => client.replace(/client\.ts$/, "index.ts"))
  .filter((index) => existsSync(index))
  .sort();

export default defineConfig({
  entry: [
    "src/api-gateway/index.ts",
    "src/credentials/index.ts",
    "src/event-bridge/index.ts",
    "src/lambda/index.ts",
    "src/lambda/runtime.ts",
    "src/resources/index.ts",
    "src/sqs/index.ts",
    ...optionalServices,
  ],
  format: "esm",
  platform: "node",
  dts: { sourcemap: false },
  sourcemap: false,
  fixedExtension: false,
});
