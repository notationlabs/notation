import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fs } from "@notation/std/resources";
import {
  LambdaFunction,
  LambdaIamRole,
  LambdaLogGroup,
  LambdaPermission,
} from "src/resources/lambda";
import type { CloudWatchLogsSubscriptionFilterCreateParams } from "src/resources/cloudwatch-logs";
import { region } from "../e2e";

/** Holds the code of the function. The test deletes it. */
export const directory = mkdtempSync(join(tmpdir(), "ne2e-filter-"));

// No log events arrive, so the filter never calls the function. The role has no
// policy, so the function couldn't write logs of its own either.
export function example(prefix: string) {
  const filePath = join(directory, "index.mjs");
  writeFileSync(filePath, "export const handler = async () => {};\n");
  const logGroup = new LambdaLogGroup("logs", { config: {} });
  const role = new LambdaIamRole("role");
  const zipFile = new fs.Zip("code", { config: { sourceFilePath: filePath } });
  const lambda = new LambdaFunction("receiver", {
    config: { Runtime: "nodejs22.x", Handler: "index.handler" },
    dependencies: { role, zipFile },
  });
  const permission = new LambdaPermission("permission", {
    config: {
      Action: "lambda:InvokeFunction",
      Principal: "logs.amazonaws.com",
    },
    dependencies: { lambda },
  });
  const filter = (
    params: Omit<
      CloudWatchLogsSubscriptionFilterCreateParams,
      "LogGroupName" | "FilterName" | "DestinationArn"
    >,
  ) => ({
    LogGroupName: logGroup.outputRef("logGroupName"),
    FilterName: prefix,
    DestinationArn: lambda.outputRef("FunctionArn"),
    ...params,
  });
  return {
    dependencies: { logGroup, role, zipFile, lambda, permission },
    config: filter({
      FilterPattern: "ERROR",
      FieldSelectionCriteria: `@aws.region = "${region}"`,
      EmitSystemFields: ["@aws.region", "@aws.account"],
    }),
    // Without the optional params, which deploy then has to clear.
    changed: filter({ FilterPattern: "" }),
    drift: filter({
      FilterPattern: "{ $.level = error }",
      FieldSelectionCriteria: `@aws.region = "${region}"`,
    }),
  };
}
