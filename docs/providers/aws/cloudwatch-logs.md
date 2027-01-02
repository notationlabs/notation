# AWS CloudWatch Logs

A metric filter watches the events that arrive in a log group, and publishes a CloudWatch metric for those that match a pattern. You can then put an alarm on the metric, for example to hear about errors that a function only writes to its log.

`cloudwatchLogs.CloudWatchLogsMetricFilter` from `@notation/aws/resources` manages a metric filter. `cloudwatchLogs.CloudWatchLogsSubscriptionFilter` manages a [subscription filter](#subscription-filter), which sends the events themselves to a function or a stream. `cloudwatchLogs.CloudWatchLogsLogStream` manages a [log stream](#log-stream), and is **Untested**. To manage the log group of a Lambda function, see [Lambda](./lambda.md#reference-resource-group-properties).

## Count the errors of a function

This filter adds 1 to the metric `Errors` for each log event of a Lambda function that contains `ERROR`:

```ts [infra/orders.ts]
import { lambda } from "@notation/aws/lambda";
import { cloudwatchLogs } from "@notation/aws/resources";

export const orders = lambda({
  id: "orders",
  code: { type: "file", path: "dist/orders.js" },
});

export const orderErrors = new cloudwatchLogs.CloudWatchLogsMetricFilter(
  "order-errors",
  {
    config: {
      LogGroupName: orders.logGroup.outputRef("logGroupName"),
      FilterName: "errors",
      FilterPattern: "ERROR",
      MetricTransformations: [
        {
          metricNamespace: "Shop/Orders",
          metricName: "Errors",
          metricValue: "1",
          defaultValue: 0, // <- published when events arrive but none match
          unit: "Count",
        },
      ],
    },
  },
);
```

The output ref in `LogGroupName` makes deploy create the log group before the filter. For a log group that Notation doesn't manage, write its name instead. CloudWatch Logs doesn't accept the ARN of the log group here.

A filter only sees events that arrive after deploy creates it. AWS charges for its metrics as custom metrics, and **each different value of a dimension is a separate metric**. Don't use a field with many values, such as a request ID, as a dimension.

## Change or delete a filter

Deploy changes a filter in place, except for its name and log group. If one of those changes, deploy creates the new filter before it deletes the old one, so both can count the same events for a short time.

AWS's documentation says that a change of `unit` has no effect on an existing filter. CloudWatch Logs does store the new unit, but Notation hasn't tested which unit the metric then gets. To be sure, change `FilterName` together with `unit`.

Deleting a filter stops the metric. CloudWatch keeps the data that it already published.

**Deploy refuses to create a filter if the log group already has one with the same name.** `PutMetricFilter` would overwrite that filter, so deploy looks for it first. These are two separate calls, so if someone else creates the filter between them, deploy overwrites it.

## Reference

| Parameter | Description |
| :--- | :--- |
| `LogGroupName` | Required. The name of a log group that exists |
| `FilterName` | Required. 1 to 512 characters without `:` and `*`, unique in the log group |
| `FilterPattern` | Required. Up to 1,024 characters in the [filter pattern syntax](https://docs.aws.amazon.com/AmazonCloudWatch/latest/logs/FilterAndPatternSyntax.html). `""` matches every event |
| `MetricTransformations` | Required. A list with exactly one [transformation](#transformation) |
| `ApplyOnTransformedLogs` | `true` matches the events after the log group's transformer has changed them. Only for a log group with a transformer. Defaults to `false` |
| `FieldSelectionCriteria` | Limits the filter by account or region, such as `@aws.region = "us-east-1"`. Up to 2,000 characters |
| `EmitSystemFieldDimensions` | Adds `"@aws.account"` or `"@aws.region"` as dimensions |

A log group can have up to 100 metric filters.

### Transformation

| Setting | Description |
| :--- | :--- |
| `metricNamespace`, `metricName` | Required. The metric to publish |
| `metricValue` | Required. A number such as `"1"`, or a field of the event such as `"$.latency"` |
| `defaultValue` | The value to publish when events arrive but none match. Can't be used with `dimensions` |
| `dimensions` | Up to 3 dimensions with the field that gives each value, such as `{ Service: "$.service" }` |
| `unit` | A CloudWatch unit, such as `"Count"` or `"Milliseconds"` |

## Subscription filter

A subscription filter sends the events of a log group that match a pattern to a Lambda function, a Kinesis stream or a Firehose delivery stream, soon after they arrive. This filter sends the errors of the function above to another function:

```ts [infra/alerts.ts]
import { lambda } from "@notation/aws/lambda";
import { cloudwatchLogs, lambda as lambdaResources } from "@notation/aws/resources";
import { orders } from "./orders";

const alerts = lambda({
  id: "alerts",
  code: { type: "file", path: "dist/alerts.js" },
});

const permission = new lambdaResources.LambdaPermission("alerts:permission", {
  config: {
    Action: "lambda:InvokeFunction",
    Principal: "logs.amazonaws.com",
    SourceArn: "arn:aws:logs:eu-west-1:123456789012:log-group:*", // <- your region and account
  },
  dependencies: { lambda: alerts.fn },
});

const filter = new cloudwatchLogs.CloudWatchLogsSubscriptionFilter("orders:errors", {
  config: {
    LogGroupName: orders.logGroup.outputRef("logGroupName"),
    FilterName: "errors",
    FilterPattern: "ERROR",
    DestinationArn: alerts.fn.outputRef("FunctionArn"),
  },
});
filter.dependOn(permission); // <- the permission must exist first
```

**Never send the log group of a function to that same function.** Each call writes new events, which call the function again, and AWS charges for all of them.

CloudWatch Logs tests the destination when deploy creates or changes a filter. A new permission can take a while to apply, so deploy tries again for a while if the destination refuses the test. If it keeps refusing, the error says which access to check.

- `RoleArn` is the role that lets `logs.amazonaws.com` write to a Kinesis or Firehose stream. A function needs the permission instead.
- Deploy changes a filter in place, except for its name and log group. If one of those changes, deploy creates the new filter first, so both can send the same events for a short time. A log group can have up to 5 subscription filters.
- **Deploy refuses a filter name that the log group already has.** If someone else creates the filter while deploy creates yours, deploy overwrites it.
- If a deploy stops while it creates a filter, check the filter in CloudWatch Logs. Delete it if that deploy made it, then deploy again.
- An OpenTelemetry (OTLP) endpoint can't be the destination. Its URL and headers can contain secrets, and Notation would save them as plain text in its state.

| Parameter | Description |
| :--- | :--- |
| `LogGroupName`, `FilterName` | Required. The name of a log group that exists, and a name that is unique in it |
| `FilterPattern` | Required. Up to 1,024 characters. `""` matches every event |
| `DestinationArn` | Required. The ARN of a function, a stream or a [logical destination](https://docs.aws.amazon.com/AmazonCloudWatch/latest/logs/CrossAccountSubscriptions.html) in another account |
| `RoleArn` | The role for a stream |
| `Distribution` | For a Kinesis stream. `"ByLogStream"` keeps the events of a log stream on one shard, and `"Random"` spreads them. Defaults to `"ByLogStream"` |
| `ApplyOnTransformedLogs` | The same as for a metric filter |
| `FieldSelectionCriteria` | The same as for a metric filter |
| `EmitSystemFields` | System fields to add to each event, such as `["@aws.account"]` |

The live test uses a Lambda function. Kinesis and Firehose destinations aren't tested, because their streams cost money or have no resource in Notation.

## Log stream

A log stream holds the log events of one source, inside a log group. Most AWS services make their own streams. Declare one for a program that writes to a fixed stream.

> **This resource is Untested.** It only follows AWS's documentation. Try it on a stage without production logs first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) it, even with `--override-loss-protection`. You can still destroy it.

Import `cloudwatchLogs` from `@notation/aws/resources`. The log group must exist:

```ts [infra/logs.ts]
import { cloudwatchLogs } from "@notation/aws/resources";

export const importer = new cloudwatchLogs.CloudWatchLogsLogStream("logs:importer", {
  config: { LogGroupName: "/shop/jobs", LogStreamName: "importer" },
});
```

- **Deleting the stream deletes its log events.**
- Both names are fixed. Deploy refuses a stream that already exists.
- **Use it in log groups with few streams.** To find the stream, deploy lists the streams of the group page by page, which is slow in a group with thousands of them.

## Permissions

For a metric filter, deploy needs `logs:PutMetricFilter`, `logs:DescribeMetricFilters` and `logs:DeleteMetricFilter` on the log group. For a subscription filter, it needs `logs:PutSubscriptionFilter`, `logs:DescribeSubscriptionFilters` and `logs:DeleteSubscriptionFilter`, and `iam:PassRole` on the role in `RoleArn`. For a log stream, it needs `logs:CreateLogStream`, `logs:DescribeLogStreams` and `logs:DeleteLogStream`.
