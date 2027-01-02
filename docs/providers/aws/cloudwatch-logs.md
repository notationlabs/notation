# AWS CloudWatch Logs

A metric filter watches the events that arrive in a log group, and publishes a CloudWatch metric for those that match a pattern. You can then put an alarm on the metric, for example to hear about errors that a function only writes to its log.

`cloudwatchLogs.CloudWatchLogsMetricFilter` from `@notation/aws/resources` manages a metric filter. `cloudwatchLogs.CloudWatchLogsLogStream` manages a [log stream](#log-stream), and is **Untested**. To manage the log group of a Lambda function, see [Lambda](./lambda.md#reference-resource-group-properties).

## Count the errors of a function

This filter adds 1 to the metric `Errors` for each log event of a Lambda function that contains `ERROR`:

```ts [infra/orders.ts]
import { lambda } from "@notation/aws/lambda";
import { cloudwatchLogs } from "@notation/aws/resources";

const orders = lambda({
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

For a metric filter, deploy needs `logs:PutMetricFilter`, `logs:DescribeMetricFilters` and `logs:DeleteMetricFilter` on the log group. For a log stream, it needs `logs:CreateLogStream`, `logs:DescribeLogStreams` and `logs:DeleteLogStream`.
