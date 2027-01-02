import type { CloudWatchLogsMetricFilterCreateParams } from "src/resources/cloudwatch-logs";
import { LambdaLogGroup } from "src/resources/lambda";

export function example(prefix: string) {
  // No log events arrive, so the filter publishes no metrics.
  const logGroup = new LambdaLogGroup("logs", { config: {} });
  const filter = (
    params: Omit<
      CloudWatchLogsMetricFilterCreateParams,
      "LogGroupName" | "FilterName"
    >,
  ) => ({
    LogGroupName: logGroup.outputRef("logGroupName"),
    FilterName: prefix,
    ...params,
  });
  const metric = {
    metricName: "Errors",
    metricNamespace: prefix,
    metricValue: "1",
  };
  return {
    dependencies: { logGroup },
    config: filter({
      FilterPattern: "ERROR",
      MetricTransformations: [{ ...metric, defaultValue: 0, unit: "Count" }],
      FieldSelectionCriteria: '@aws.region = "us-east-1"',
      EmitSystemFieldDimensions: ["@aws.account"],
    }),
    drift: filter({
      FilterPattern: "WARN",
      MetricTransformations: [{ ...metric, metricValue: "2" }],
    }),
    // Without the two optional params, which deploy then has to clear.
    changed: filter({
      FilterPattern: "{ $.level = error }",
      MetricTransformations: [
        { ...metric, dimensions: { Service: "$.service" }, unit: "None" },
      ],
    }),
  };
}
