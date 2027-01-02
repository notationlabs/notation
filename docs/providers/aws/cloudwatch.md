# Amazon CloudWatch

Amazon CloudWatch collects metrics, and its alarms tell you when one crosses a limit. Notation manages these parts of it:

| Class                                                                       | Manages                                                   | Status       |
| :-------------------------------------------------------------------------- | :-------------------------------------------------------- | :----------- |
| [`CloudWatchMetricAlarm`](#metric-alarm)                                    | An alarm on a metric, an expression or a PromQL query     | Tested       |
| [`CloudWatchResourceMetricsConfiguration`](#resource-metrics-configuration) | Which detailed metrics CloudWatch collects for a resource | **Untested** |
| [`CloudWatchAlarmMuteRule`](#alarm-mute-rule)                               | When alarms don't run their actions                       | **Untested** |
| [`CloudWatchAnomalyDetector`](#anomaly-detector)                            | A model of the normal values of a metric                  | **Untested** |
| [`CloudWatchMetricStream`](#metric-stream)                                  | The metrics that CloudWatch sends to Firehose             | **Untested** |
| [`CloudWatchDashboard`](#dashboard)                                         | A dashboard with widgets                                  | **Untested** |
| [`CloudWatchInsightRule`](#contributor-insights-rule)                       | Which contributors CloudWatch counts in your logs         | **Untested** |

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

## Anomaly detector

An anomaly detector learns which values are normal for a metric at each time of the day and week. An alarm can then watch for values outside that band.

> **This resource is Untested.** It only follows AWS's documentation. Try it on a stage without production alarms first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) it, even with `--override-loss-protection`. You can still change it in place or destroy it.

This detector learns how long a Lambda function takes, and ignores the values from an outage:

```ts [infra/alarms.ts]
import { CloudWatchAnomalyDetector } from "@notation/aws/resources/cloudwatch";

export const latency = new CloudWatchAnomalyDetector("latency", {
  config: {
    SingleMetricAnomalyDetector: {
      Namespace: "AWS/Lambda",
      MetricName: "Duration",
      Dimensions: [
        { Name: "FunctionName", Value: orders.fn.outputRef("FunctionName") },
      ],
      Stat: "Average",
    },
    Configuration: {
      MetricTimezone: "Europe/London",
      ExcludedTimeRanges: [
        { StartTime: "2027-01-01T00:00:00Z", EndTime: "2027-01-01T06:00:00Z" },
      ],
    },
  },
});
```

To learn the result of an expression, use `MetricMathAnomalyDetector` in place of `SingleMetricAnomalyDetector`.

- **Deleting a detector loses its trained model.** A new detector has to learn the metric again. Deploy and [`notation destroy`](../../cli/destroy.md) ask you to approve that first. Alarms that use the detector stay, but have no band.
- Deploy refuses a metric or expression that might already have a detector, because CloudWatch would change that one. CloudWatch makes a detector itself when you create an alarm with an anomaly detection band, so deploy the detector before the alarm.
- If someone creates a detector for the metric between Notation's check and its create, deploy overwrites its settings and manages it from then on.
- You can change `Configuration` and `MetricCharacteristics`, but not remove a setting from them. To exclude no times, set `ExcludedTimeRanges` to `[]`. A change of the metric is refused.
- Write a time in UTC, without fractions of a second.
- If a deploy stops while it creates a detector, the next one refuses the metric. Delete the detector in CloudWatch only if that deploy made it.

The output is `AnomalyDetectorId`. Deploy needs the permissions `PutAnomalyDetector`, `DescribeAnomalyDetectors` and `DeleteAnomalyDetector` of `cloudwatch`.

## Metric stream

A metric stream sends the values of your metrics to Amazon Data Firehose soon after CloudWatch gets them, for example to keep them in S3.

> **This resource is Untested.** It only follows AWS's documentation. Try it on a stage without production metrics first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) it, even with `--override-loss-protection`. You can still change it in place or destroy it.

This stream sends the metrics of Lambda. The delivery stream and the role must exist:

```ts [infra/metrics.ts]
import { CloudWatchMetricStream } from "@notation/aws/resources/cloudwatch";

export const archive = new CloudWatchMetricStream("archive", {
  config: {
    Name: "shop-metrics",
    FirehoseArn:
      "arn:aws:firehose:eu-west-1:123456789012:deliverystream/shop-metrics",
    RoleArn: "arn:aws:iam::123456789012:role/shop-metrics", // <- can write to Firehose
    OutputFormat: "json",
    IncludeFilters: [{ Namespace: "AWS/Lambda" }], // <- otherwise it sends every metric
  },
});
```

**AWS charges for each metric that the stream sends.** `StatisticsConfigurations` adds statistics such as `p99`, and they cost more.

- `OutputFormat` is `"json"`, `"opentelemetry0.7"` or `"opentelemetry1.0"`.
- Use either `IncludeFilters` or `ExcludeFilters`. You can change them, `StatisticsConfigurations` and `IncludeLinkedAccountsMetrics`, but deploy refuses to remove them.
- If someone else adds a filter or statistics that your code doesn't have, an update keeps them. If your code has one kind of filter, an update removes the other kind, because AWS accepts only one.
- `Name` is fixed. Deploy refuses a name that a stream already has. If someone creates a stream with the name between Notation's check and its create, deploy overwrites it.
- If a deploy stops while it creates a stream, check the stream in CloudWatch. Delete it if that deploy made it, then deploy again.
- Notation doesn't start or stop a stream. The output `State` says whether it runs.
- Deleting the stream stops the sending. The metrics that it already sent stay where Firehose put them.

The outputs are `Arn` and `State`. Deploy needs the permissions `PutMetricStream`, `GetMetricStream`, `DeleteMetricStream`, `ListTagsForResource`, `TagResource` and `UntagResource` of `cloudwatch`, and `iam:PassRole` for the role.

## Dashboard

A dashboard shows metrics, alarms and text on one page of the CloudWatch console.

> **This resource is Untested.** It only follows AWS's documentation. Try it on a stage without production dashboards first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) it, even with `--override-loss-protection`. You can still change it in place or destroy it.

```ts [infra/dashboard.ts]
import { CloudWatchDashboard } from "@notation/aws/resources/cloudwatch";

export const overview = new CloudWatchDashboard("overview", {
  config: {
    DashboardName: "shop-overview",
    DashboardBody: {
      widgets: [
        {
          type: "metric",
          width: 12,
          height: 6,
          properties: {
            title: "Errors",
            region: "eu-west-1",
            stat: "Sum",
            metrics: [
              [
                "AWS/Lambda",
                "Errors",
                "FunctionName",
                orders.fn.outputRef("FunctionName"),
              ],
            ],
          },
        },
      ],
    },
    Tags: { team: "shop" },
  },
});
```

`DashboardBody` is an object in the form of AWS's [dashboard body](https://docs.aws.amazon.com/AmazonCloudWatch/latest/APIReference/CloudWatch-Dashboard-Body-Structure.html). To start from a dashboard that you made in the console, copy its source from there.

- **Deploy undoes changes that someone makes in the console.** It replaces the whole body, so copy a change that you want to keep into your code first.
- `DashboardName` can't change. It is unique in the account, and not only in a region, so put the stage into the name.
- Deploy refuses a name that is taken. If someone creates a dashboard with the name between Notation's check and its create, deploy overwrites it.
- If a deploy stops while it creates a dashboard, check the dashboard in CloudWatch. Delete it if that deploy made it, then deploy again.
- CloudWatch can save a dashboard although it has warnings about it. Deploy doesn't show them, so look at the dashboard after the first deploy.
- **Don't put a secret in the body.** Notation saves it in its state as plain text, and everyone who can read the dashboard sees it. Deploy refuses a credential of another resource there, but it can't recognise a secret that you type.

The output is `DashboardArn`. Deploy needs the permissions `PutDashboard`, `GetDashboard`, `DeleteDashboards`, `ListTagsForResource`, `TagResource` and `UntagResource` of `cloudwatch`.

## Contributor Insights rule

A Contributor Insights rule reads log groups and counts who or what occurs most, such as the IP addresses with the most requests.

> **This resource is Untested.** It only follows AWS's documentation. Try it on a stage without production rules first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) it, even with `--override-loss-protection`. You can still change it in place or destroy it.

```ts [infra/insights.ts]
import { CloudWatchInsightRule } from "@notation/aws/resources/cloudwatch";

export const callers = new CloudWatchInsightRule("callers", {
  config: {
    Name: "shop-top-callers",
    State: "ENABLED",
    Definition: {
      Schema: { Name: "CloudWatchLogRule", Version: 1 },
      LogGroupNames: ["/shop/api"],
      LogFormat: "JSON",
      Contribution: { Keys: ["$.ip"], Filters: [] },
      AggregateOn: "Count",
    },
  },
});
```

`Definition` is an object in the form of AWS's [rule syntax](https://docs.aws.amazon.com/AmazonCloudWatch/latest/monitoring/ContributorInsights-RuleSyntax.html), with at most 8,192 ASCII characters as JSON.

- **Deleting a rule can lose its historical data**, also if you create a rule with the same name again. Deploy and [`notation destroy`](../../cli/destroy.md) ask you to approve that first. To only stop the rule, set `State` to `"DISABLED"`.
- `State` is required, because an enabled rule costs money for each log event that matches.
- `Name` can't change. It can have letters, digits and `. _ - @ + = ,`. CloudWatch allows more characters, but deploy couldn't find the tags then.
- `ApplyOnTransformedLogs: true` makes the rule read log events after their transformation. If your code leaves it out, deploy keeps what someone else has set. If you remove it from your code, deploy turns it off.
- Deploy refuses a name that is taken. If someone creates a rule with the name between Notation's check and its create, deploy overwrites it. If a deploy stops while it creates a rule, delete the rule if that deploy made it, then deploy again.
- **Notation doesn't create managed rules**, which AWS offers for resources such as a VPC endpoint service.
- If CloudWatch returns the definition with members that you didn't write, every deploy shows a change. Add them to your code then.
- Don't put a secret in the definition, because Notation saves it in its state as plain text. Deploy refuses a credential of another resource there.

Deploy needs the permissions `PutInsightRule`, `DescribeInsightRules`, `EnableInsightRules`, `DisableInsightRules`, `DeleteInsightRules`, `ListTagsForResource`, `TagResource` and `UntagResource` of `cloudwatch`.
