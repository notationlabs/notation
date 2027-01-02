# Amazon CloudWatch

Amazon CloudWatch collects metrics, and its alarms tell you when one crosses a limit. Notation manages these parts of it:

| Class | Manages | Status |
| :--- | :--- | :--- |
| [`CloudWatchMetricAlarm`](#metric-alarm) | An alarm on a metric, an expression or a PromQL query | Tested |
| [`CloudWatchResourceMetricsConfiguration`](#resource-metrics-configuration) | Which detailed metrics CloudWatch collects for a resource | **Untested** |
| [`CloudWatchAlarmMuteRule`](#alarm-mute-rule) | When alarms don't run their actions | **Untested** |

CloudWatch is an [optional service](./overview.md#optional-services), so install its package first:

```sh [Terminal]
@pm.add("@notation/blueprints-aws-cloudwatch")
```

## Metric alarm

Import the class from the path of the service, `@notation/aws/resources/cloudwatch`. This alarm sends a message to an [SNS topic](./sns.md) when a Lambda function fails in 2 of 3 minutes:

```ts [infra/alarms.ts]
import { lambda } from "@notation/aws/lambda";
import { sns } from "@notation/aws/resources";
import { CloudWatchMetricAlarm } from "@notation/aws/resources/cloudwatch";

const orders = lambda({
  id: "orders",
  code: { type: "file", path: "dist/orders.js" },
});

const alerts = new sns.Topic("topic:alerts");

export const ordersFail = new CloudWatchMetricAlarm("orders-fail", {
  config: {
    AlarmName: "shop-orders-fail",
    Namespace: "AWS/Lambda",
    MetricName: "Errors",
    Dimensions: [
      { Name: "FunctionName", Value: orders.fn.outputRef("FunctionName") },
    ],
    Statistic: "Sum",
    Period: 60, // <- seconds in each data point
    EvaluationPeriods: 3, // <- look at the newest 3 data points
    DatapointsToAlarm: 2, // <- alarm if 2 of them cross the threshold
    Threshold: 0,
    ComparisonOperator: "GreaterThanThreshold",
    TreatMissingData: "notBreaching",
    AlarmActions: [alerts.outputRef("TopicArn")],
  },
});
```

To watch a calculation, use `Metrics` in place of `Namespace`, `MetricName`, `Dimensions`, `Statistic` and `Period`. Each entry has an `Id` and either a `MetricStat` or an `Expression`. The alarm watches the entry without `ReturnData: false`.

To watch a PromQL query, use `EvaluationCriteria` and `EvaluationInterval`. **Alarms with PromQL aren't tested.** Deploy only compares the parameters in your code for such an alarm, so it can't see settings that someone added outside Notation.

- **Deploy refuses a name that any alarm in the account and region already has.** If someone else creates a metric alarm with the name while deploy creates yours, deploy overwrites it.
- Deploy changes an alarm in place, except for `AlarmName`. It removes settings that aren't in your code. It creates an alarm with a new name before it deletes the old one.
- If a deploy stops while it creates an alarm, check the alarm in CloudWatch. Delete it if that deploy made it, then deploy again.
- `ActionsEnabled: false` keeps the alarm but turns off its actions.
- AWS charges for alarms.

The other parameters have the names of the [`PutMetricAlarm`](https://docs.aws.amazon.com/AmazonCloudWatch/latest/APIReference/API_PutMetricAlarm.html) request. Notation doesn't manage composite alarms or log alarms.

Deploy needs `cloudwatch:PutMetricAlarm`, `cloudwatch:DeleteAlarms`, `cloudwatch:ListTagsForResource`, `cloudwatch:TagResource` and `cloudwatch:UntagResource` on the alarm. It needs `cloudwatch:DescribeAlarms` on `*`.

## Resource metrics configuration

A resource metrics configuration turns on detailed metrics for an AWS resource that you already have.

> **This resource is Untested.** It only follows AWS's documentation. Try it on a stage without production resources first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) it, even with `--override-loss-protection`. You can still destroy it.

Import the class from the path of the service, `@notation/aws/resources/cloudwatch`:

```ts [infra/metrics.ts]
import { CloudWatchResourceMetricsConfiguration } from "@notation/aws/resources/cloudwatch";

export const metrics = new CloudWatchResourceMetricsConfiguration("metrics", {
  config: {
    ResourceArn: "arn:aws:service:eu-north-1:123456789012:resource/orders", // <- the ARN of your resource
    MetricSelections: [{ IncludeMetrics: ["MetricName"] }], // <- names of its metrics
  },
});
```

- `ResourceArn` is fixed, and the AWS resource must exist. Deploy refuses a resource that already has a configuration.
- `MetricSelections` has one entry, with 1 to 500 metric names. Without it, you don't limit which metrics CloudWatch collects.
- Deleting the configuration stops the collection. CloudWatch keeps the metrics that it already has.

Deploy needs the permissions `CreateResourceMetricsConfiguration`, `GetResourceMetricsConfiguration`, `UpdateResourceMetricsConfiguration` and `DeleteResourceMetricsConfiguration` of `cloudwatch`. To limit them to some resources, use the condition key `cloudwatch:ResourceArn` with `Resource` set to `*`.

## Alarm mute rule

An alarm mute rule keeps alarms quiet at planned times.

> **This resource is Untested.** It only follows AWS's documentation. Try it on a stage without production resources first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) it, even with `--override-loss-protection`. You can still destroy it.

This rule mutes an alarm for two hours every Sunday night:

```ts [infra/alarms.ts]
import { CloudWatchAlarmMuteRule } from "@notation/aws/resources/cloudwatch";

export const maintenance = new CloudWatchAlarmMuteRule("maintenance", {
  config: {
    Name: "shop-maintenance",
    Rule: {
      Schedule: {
        Expression: "cron(0 2 * * SUN)",
        Duration: "PT2H",
        Timezone: "UTC",
      },
    },
    MuteTargets: { AlarmNames: ["shop-errors"] },
    Tags: { team: "shop" },
  },
});
```

- **While the rule is active, its alarms don't run their actions**, such as sending a message. If you delete it then, alarms that are in the state `ALARM` run their actions at once.
- `Name` is fixed, and `Tags` is required, but can be `{}`. `Description`, `StartDate` and `ExpireDate` are optional. Dates are `Date` objects.
- Set `Timezone`. If CloudWatch returns a default for it, every deploy shows a change.
- You can change `Description`, `MuteTargets`, `StartDate` and `ExpireDate`, but not remove them.
- Deploy refuses a rule that already exists. If someone creates a rule with the same name between Notation's check and its create, deploy overwrites it.

Deploy needs the permissions `PutAlarmMuteRule`, `GetAlarmMuteRule`, `DeleteAlarmMuteRule`, `ListTagsForResource`, `TagResource` and `UntagResource` of `cloudwatch`.
