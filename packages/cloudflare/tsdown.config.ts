import { copyFile } from "node:fs/promises";
import { build } from "esbuild";
import { defineConfig } from "tsdown";

export default defineConfig({
  entry: [
    "src/kv/index.ts",
    "src/resources/index.ts",
    "src/services/index.ts",
    "src/stateless/index.ts",
    "src/workers/index.ts",
    "src/workers/runtime.ts",
  ],
  format: "esm",
  platform: "node",
  dts: { sourcemap: false },
  sourcemap: false,
  fixedExtension: false,
  hooks: {
    async "build:done"() {
      await build({
        entryPoints: ["src/services/runtime.mjs"],
        outfile: "dist/services/runtime.mjs",
        bundle: true,
        format: "esm",
        platform: "node",
        external: ["cloudflare:*"],
      });
      await copyFile(
        "src/services/runtime.d.mts",
        "dist/services/runtime.d.mts",
      );
    },
  },
});
