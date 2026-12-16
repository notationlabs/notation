import { defineConfig } from "tsdown";

export default defineConfig({
  entry: {
    "resources/index": "src/resources/index.ts",
    "stateless/index": "src/stateless/index.ts",
  },
  format: "esm",
  platform: "node",
  dts: { sourcemap: false },
  sourcemap: false,
  fixedExtension: false,
});
