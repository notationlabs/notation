import type { CodegenConfig } from "@notation/codegen";

export default {
  runtime: "src/api/operation",
  provider: "@notation/cloudflare/resources",
  tests: [
    "test/api/operation.test.ts",
    "test/resources/r2/generated-*.test.ts",
  ],
} satisfies CodegenConfig;
