import type { DialectFactsOf } from "@notation/codegen/facts";
import type { ErrorMatcher } from "./operation";

/** How @notation/codegen drafts into this package. */
export const dialect = {
  encoding: {
    kind: "aws-sdk",
    clientModule: "src/resources/utils/aws-clients",

    // The names don't follow from the service's name, so each service is
    // listed.
    services: {
      "CloudWatch Logs": {
        sdkPackage: "@aws-sdk/client-cloudwatch-logs",
        client: "cloudWatchLogsClient",
      },
    },
  },
  errorCode: "string",
} satisfies DialectFactsOf<ErrorMatcher, typeof import("./operation")>;
