import type { DialectFacts } from "../../src/facts.ts";

// Copies of the facts in packages/cloudflare and packages/aws. The tests of
// loadDialect check that they agree. Importing the packages' files instead
// would make tsc here follow their `src/` path alias.

export const cloudflare: DialectFacts = {
  encoding: { kind: "http" },
  errorCode: "number",
  nulls: true,
  runtimeParams: { account_id: "accountId" },
  result: "result",
};

export const aws: DialectFacts = {
  encoding: {
    kind: "aws-sdk",
    clientModule: "src/resources/utils/aws-clients",
    services: {
      "CloudWatch Logs": {
        sdkPackage: "@aws-sdk/client-cloudwatch-logs",
        client: "cloudWatchLogsClient",
      },
    },
  },
  errorCode: "string",
};
