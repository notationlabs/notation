import { Topic } from "src/resources/sns";

// Nobody publishes the metric, so the alarm never leaves INSUFFICIENT_DATA.
export function example(prefix: string) {
  const first = new Topic("first");
  const second = new Topic("second");
  const alarm = {
    AlarmName: prefix,
    ComparisonOperator: "GreaterThanThreshold" as const,
    EvaluationPeriods: 3,
  };
  const metric = {
    Namespace: prefix,
    MetricName: "Errors",
    Dimensions: [
      { Name: "Service", Value: "orders" },
      { Name: "Region", Value: "north" },
    ],
  };
  const config = {
    ...alarm,
    ...metric,
    AlarmDescription: "created",
    ActionsEnabled: false,
    AlarmActions: [second.outputRef("TopicArn"), first.outputRef("TopicArn")],
    OKActions: [first.outputRef("TopicArn")],
    Statistic: "Sum" as const,
    Period: 300,
    Unit: "Count" as const,
    DatapointsToAlarm: 2,
    Threshold: 0.5,
    TreatMissingData: "notBreaching" as const,
    Tags: { run: prefix, stage: "one" },
  };
  return {
    dependencies: { first, second },
    config,
    drift: {
      ...config,
      AlarmDescription: "drifted",
      // CloudWatch returns several actions in a random order. The test reads
      // the drift with the params of `changed`, which can't restore the order.
      AlarmActions: [first.outputRef("TopicArn")],
      Tags: { run: prefix, added: "outside" },
    },
    // Leaves out most params, which deploy then has to remove.
    changed: {
      ...alarm,
      Threshold: 10,
      Metrics: [
        { Id: "percent", Expression: "errors * 100", Label: "Errors" },
        {
          Id: "errors",
          MetricStat: {
            Metric: { Namespace: prefix, MetricName: "Errors" },
            Period: 300,
            Stat: "Sum",
          },
          ReturnData: false,
        },
      ],
      Tags: { run: prefix },
    },
  };
}
