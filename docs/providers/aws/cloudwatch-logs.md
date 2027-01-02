# AWS CloudWatch Logs

A metric filter watches the events that arrive in a log group, and publishes a CloudWatch metric for those that match a pattern. You can then put an alarm on the metric, for example to hear about errors that a function only writes to its log.

`cloudwatchLogs.CloudWatchLogsMetricFilter` from `@notation/aws/resources` manages a metric filter. `cloudwatchLogs.CloudWatchLogsSubscriptionFilter` manages a [subscription filter](#subscription-filter), which sends the events themselves to a function or a stream. `cloudwatchLogs.CloudWatchLogsLogStream` manages a [log stream](#log-stream). Other classes manage [log delivery](#log-delivery), [destinations for other accounts](#destination-for-other-accounts), [saved queries](#saved-query) and [resource policies](#resource-policy). The classes for [scheduled queries](#scheduled-query) and [log anomaly detectors](#log-anomaly-detector) are **Untested**. To manage the log group of a Lambda function, see [Lambda](./lambda.md#reference-resource-group-properties).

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

Import `cloudwatchLogs` from `@notation/aws/resources`. The log group must exist:

```ts [infra/logs.ts]
import { cloudwatchLogs } from "@notation/aws/resources";

export const importer = new cloudwatchLogs.CloudWatchLogsLogStream("logs:importer", {
  config: { LogGroupName: "/shop/jobs", LogStreamName: "importer" },
});
```

- **Deleting the stream deletes its log events**, so deploy asks you to approve that first.
- Both names are fixed. Deploy refuses to change them, because [replacing](../../core/reconciliation.md#replacement) the stream would delete its events. Declare a second stream with another ID instead.
- Deploy refuses a stream that already exists.
- **Use it in log groups with few streams.** To find the stream, deploy lists the streams of the group page by page, which is slow in a group with thousands of them.

The live test creates a stream, deletes it outside Notation, deploys it again and destroys it. It doesn't write log events.

## Log delivery

Some AWS services deliver their logs through CloudWatch Logs. A delivery source is the AWS resource that makes the logs, and a delivery destination is where they go.

| Class | Manages | Status |
| :--- | :--- | :--- |
| `CloudWatchLogsDeliverySource` | The resource that sends logs | Tested |
| `CloudWatchLogsDeliveryDestination` | The bucket, log group or stream that gets logs | Tested |
| `CloudWatchLogsDelivery` | The connection of a source to a destination | Tested |
| `CloudWatchLogsDeliveryDestinationPolicy` | Which other accounts can deliver to a destination | **Untested** |

```ts [infra/logs.ts]
import { cloudwatchLogs } from "@notation/aws/resources";

export const source = new cloudwatchLogs.CloudWatchLogsDeliverySource("logs:cdn", {
  config: {
    DeliverySourceName: "shop-cdn",
    ResourceArn: "arn:aws:cloudfront::123456789012:distribution/E1ABCDEF2GHIJK",
    LogType: "ACCESS_LOGS",
  },
});

export const archive = new cloudwatchLogs.CloudWatchLogsDeliveryDestination("logs:archive", {
  config: {
    DeliveryDestinationName: "shop-archive",
    DeliveryDestinationType: "S3",
    DeliveryDestinationConfiguration: {
      destinationResourceArn: "arn:aws:s3:::shop-logs",
    },
    OutputFormat: "json",
  },
});

export const delivery = new cloudwatchLogs.CloudWatchLogsDelivery("logs:cdn-to-archive", {
  config: {
    DeliverySourceName: source.outputRef("DeliverySourceName"),
    DeliveryDestinationArn: archive.outputRef("Arn"),
    S3DeliveryConfiguration: { suffixPath: "{DistributionId}/{yyyy}/{MM}/{dd}" },
  },
});
```

**Logs flow only while a delivery connects the two.** If you destroy the delivery, the logs of that time aren't delivered later. Logs that were delivered stay in the destination.

You can change these parameters in place:

| Class | Can change | Fixed |
| :--- | :--- | :--- |
| `CloudWatchLogsDeliverySource` | `DeliverySourceConfiguration`, `Tags` | `DeliverySourceName`, `ResourceArn`, `LogType` |
| `CloudWatchLogsDeliveryDestination` | `DeliveryDestinationConfiguration`, `RoleArn`, `Tags` | `DeliveryDestinationName`, `DeliveryDestinationType`, `OutputFormat` |
| `CloudWatchLogsDelivery` | `RecordFields`, `FieldDelimiter`, `S3DeliveryConfiguration`, `Tags` | `DeliverySourceName`, `DeliveryDestinationArn` |

- **Deploy refuses a change of a fixed parameter**, because [replacing](../../core/reconciliation.md#replacement) one of these resources would stop the logs. To deliver somewhere else, declare a second destination and a second delivery with their own IDs, deploy, and then remove the old ones.
- AWS accepts one source for each `ResourceArn` and `LogType`, so you can't declare a second source for the same logs. To rename a source, remove it and its deliveries, deploy, and then declare them again.
- If someone deletes a source or destination and makes it again with another `LogType`, `OutputFormat` or type, deploy refuses to continue. Deploy can't see a different `ResourceArn`.
- `DeliveryDestinationConfiguration` can change only to a destination of the same type, such as another bucket.
- For traces to X-Ray, set `DeliveryDestinationType: "XRAY"` and a `RoleArn`, and leave out `DeliveryDestinationConfiguration`.
- Deploy refuses a source or destination that already exists. If someone creates one with the same name between Notation's check and its create, deploy can overwrite it.
- **When you connect a bucket, AWS adds statements to the bucket's policy and writes empty objects under `AWSLogs/`.** Notation doesn't remove them when you destroy the delivery. Empty the bucket before you delete it.
- `Tags` holds all tags. Deploy removes a tag that someone else added.

These settings of a delivery are optional:

| Parameter | Description |
| :--- | :--- |
| `RecordFields` | The fields of each record, in order, with all fields that the source requires |
| `FieldDelimiter` | Up to 5 characters between the fields, for the formats `plain`, `w3c` and `raw` |
| `S3DeliveryConfiguration` | `suffixPath` and `enableHiveCompatiblePath`. AWS accepts it only if the destination is a bucket |
| `Tags` | The tags of the delivery. Deploy removes the tags that someone else added |

- **Deploy refuses to remove a setting**, also one inside `S3DeliveryConfiguration`, because AWS doesn't document how. Set it to the value that you want, or remove the delivery, deploy, and then declare it again.
- Deploy doesn't report a change of a setting that your code doesn't set, and an update keeps it.
- AWS can put a prefix such as `AWSLogs/123456789012/CloudFront/` before `suffixPath`. Deploy doesn't take that for a change, and so it doesn't notice if someone changes only the prefix.
- The source and the destination of a delivery are fixed. Declare a second delivery to send the logs somewhere else.
- Deploy refuses a source and destination that are already connected. If a deploy stops while it creates a delivery, check the deliveries of the source, and delete the new one only if that deploy made it.

The live tests send the logs of an EventBridge event bus to S3 buckets. They create, update, repair and destroy all three resources. They don't wait for logs to arrive, and don't test other services, log groups, Firehose streams, X-Ray or another account.

### Deliver from another account

The account of the destination needs a policy that lets the other account create the delivery.

> **`CloudWatchLogsDeliveryDestinationPolicy` is Untested.** It only follows AWS's documentation. Try it on a stage without production logs first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) it, even with `--override-loss-protection`. You can still destroy it.

```ts [infra/logs.ts]
export const fromShop = new cloudwatchLogs.CloudWatchLogsDeliveryDestinationPolicy("logs:from-shop", {
  config: {
    DeliveryDestinationName: archive.outputRef("DeliveryDestinationName"),
    DeliveryDestinationPolicy: {
      Version: "2012-10-17",
      Statement: [
        {
          Effect: "Allow",
          Principal: { AWS: "999999999999" }, // <- the account that sends logs
          Action: "logs:CreateDelivery",
          Resource: [
            "arn:aws:logs:us-east-1:123456789012:delivery-source:*",
            "arn:aws:logs:us-east-1:123456789012:delivery:*",
            "arn:aws:logs:us-east-1:123456789012:delivery-destination:shop-archive",
          ],
        },
      ],
    },
  },
});
```

- AWS says that the policy must allow log delivery in general, and delivery to this destination.
- A destination has one policy, so put all statements in one resource. It takes up to 51,200 bytes.
- Deploy refuses a destination that already has a policy. If someone writes one between Notation's check and its first write, deploy overwrites it.
- If someone changes the policy outside Notation, the next deploy writes yours again.
- Removing the policy takes away the access that it gave.

## Destination for other accounts

A destination lets other accounts send the events of their log groups to a Kinesis or Firehose stream in this account. They put its ARN into `DestinationArn` of a [subscription filter](#subscription-filter).

| Class | Manages | Status |
| :--- | :--- | :--- |
| `CloudWatchLogsDestination` | A destination, its access policy and its tags | Tested |

```ts [infra/logs.ts]
import { cloudwatchLogs } from "@notation/aws/resources";

export const central = new cloudwatchLogs.CloudWatchLogsDestination("logs:central", {
  config: {
    DestinationName: "central",
    TargetArn: "arn:aws:kinesis:eu-west-1:123456789012:stream/central-logs",
    RoleArn: "arn:aws:iam::123456789012:role/logs-to-kinesis", // <- logs.amazonaws.com writes with it
    AccessPolicy: {
      Version: "2012-10-17",
      Statement: [
        {
          Effect: "Allow",
          Principal: { AWS: "999999999999" }, // <- the account that sends logs
          Action: "logs:PutSubscriptionFilter",
          Resource: "arn:aws:logs:eu-west-1:123456789012:destination:central",
        },
      ],
    },
  },
});
```

- **Deleting the destination disables the subscription filters that use it, also in the other accounts.** Deploy and [`notation destroy`](../../cli/destroy.md) ask you to approve that first.
- `DestinationName` is fixed. Deploy refuses to [replace](../../core/reconciliation.md#replacement) the destination, because that would also disable those filters. To move to another name, declare a second destination, move the filters to it, and then remove the old one.
- You can change `TargetArn`, `RoleArn`, `AccessPolicy` and `Tags` in place. The policy takes up to 5,120 bytes.
- AWS sends a test message to the stream before it accepts the destination. A new role can take some seconds to work, so deploy tries again while AWS refuses the test.
- To change the policy from single accounts to an organization, update the subscription filters of the senders first. Then deploy the new policy with `ForceUpdate: true`.
- Deploy refuses a name that is taken. If someone else creates the destination between Notation's check and its create, deploy overwrites it.
- If AWS refuses the policy of a new destination, deploy fails but keeps the destination, which nobody can use yet. Fix the policy and deploy again.
- `Tags` holds all tags of the destination. Deploy removes a tag that someone else added.

The live test uses a Firehose stream and its own account. It doesn't test a Kinesis stream, a sender in another account, or `ForceUpdate`.

The output is `Arn`.

## Scheduled query

A scheduled query runs a query on a schedule and can write the results to S3.

| Class | Manages | Status |
| :--- | :--- | :--- |
| `CloudWatchLogsScheduledQuery` | A query, its schedule and where its results go | **Untested** |

> **This resource is Untested.** It only follows AWS's documentation. Try it on a stage without production logs first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) it, even with `--override-loss-protection`. You can still destroy it.

```ts [infra/logs.ts]
import { cloudwatchLogs } from "@notation/aws/resources";

export const daily = new cloudwatchLogs.CloudWatchLogsScheduledQuery("logs:daily-errors", {
  config: {
    ScheduledQueryName: "shop-daily-errors",
    QueryLanguage: "CWLI",
    QueryString: "filter @message like /ERROR/ | stats count() by bin(1h)",
    LogGroupIdentifiers: ["/shop/jobs"],
    ScheduleExpression: "cron(0 6 * * ? *)",
    StartTimeOffset: 86400,
    ExecutionRoleArn: "arn:aws:iam::123456789012:role/shop-queries",
    DestinationConfiguration: {
      s3Configuration: {
        destinationIdentifier: "s3://shop-logs/errors",
        roleArn: "arn:aws:iam::123456789012:role/shop-queries",
      },
    },
  },
});
```

- `StartTimeOffset` is how many seconds back the query looks. **You pay for the data that each run scans.**
- `ScheduledQueryName` is fixed. You can change an optional parameter, but not remove it. To pause the query, set `State: "DISABLED"`.
- Don't write secrets into `QueryString`, because it is in the state as plain text.
- Deleting the query keeps the results that it already wrote.

## Saved query

A query definition saves a query of CloudWatch Logs Insights, so that everyone in the account can run it from the console.

| Class | Manages | Status |
| :--- | :--- | :--- |
| `CloudWatchLogsQueryDefinition` | A saved query and its log groups | Tested |

```ts [infra/logs.ts]
import { cloudwatchLogs } from "@notation/aws/resources";

export const errors = new cloudwatchLogs.CloudWatchLogsQueryDefinition("logs:errors", {
  config: {
    Name: "shop/errors", // <- the query "errors" in the folder "shop"
    QueryString: "fields @timestamp, @message | filter @message like /ERROR/",
    LogGroupNames: ["/shop/jobs"],
  },
});
```

- `QueryLanguage` is `"CWLI"`, `"SQL"` or `"PPL"`. An SQL query names its log groups in the text, so leave out `LogGroupNames`.
- `Parameters` lists up to 20 parameters with a `name`, and optionally a `defaultValue` and a `description`. The query uses one as `{{name}}`.
- Deploy changes a query in place, also its name. It refuses to remove `QueryLanguage` or `Parameters`, but you can set `Parameters` to `[]`.
- **Deploy refuses a name that another saved query has**, although CloudWatch Logs allows it. If a deploy stopped while it saved the query, delete that query and deploy again.
- Don't write secrets into the query or its parameters, because they are in the state as plain text.

The live test saves a query in `CWLI`. It doesn't run the query, or test `SQL` and `PPL`.

The output is `QueryDefinitionId`.

## Resource policy

Some AWS services, such as Route 53 and OpenSearch, can write to a log group only if a policy of the account lets them.

| Class | Manages | Status |
| :--- | :--- | :--- |
| `CloudWatchLogsResourcePolicy` | A policy for the log groups of the account | Tested |

```ts [infra/logs.ts]
import { cloudwatchLogs } from "@notation/aws/resources";

export const dnsLogs = new cloudwatchLogs.CloudWatchLogsResourcePolicy("logs:dns", {
  config: {
    PolicyName: "shop-dns-logs",
    PolicyDocument: {
      Version: "2012-10-17",
      Statement: [
        {
          Effect: "Allow",
          Principal: { Service: "route53.amazonaws.com" },
          Action: ["logs:CreateLogStream", "logs:PutLogEvents"],
          Resource: "arn:aws:logs:us-east-1:123456789012:log-group:/shop/dns:*",
        },
      ],
    },
  },
});
```

- **AWS allows 10 of these policies in each region of an account.** One policy can have several statements, and up to 51,200 bytes.
- `PolicyName` is fixed. Deploy refuses to change it, because [replacing](../../core/reconciliation.md#replacement) the policy would take the access away for a time. Declare a second policy with the new name, deploy, and then remove the old one.
- Deploy refuses a name that the account already has. If someone else writes a policy with the name between Notation's check and its create, deploy overwrites it.
- If a deploy stops while it writes a new policy, the next one refuses the name too. Delete the policy only if that deploy wrote it.
- **Deleting the policy stops the services that it lets in from writing logs.** The logs that they already wrote stay.
- Notation doesn't manage the policy of a single log group.

The live test creates, changes, repairs and destroys a policy. It doesn't test that a service can write logs with it.

## Log anomaly detector

A log anomaly detector learns the patterns in the events of a log group, and reports events that don't fit them.

| Class | Manages | Status |
| :--- | :--- | :--- |
| `CloudWatchLogsLogAnomalyDetector` | The detector of a log group | **Untested** |

> **This resource is Untested.** It only follows AWS's documentation. Try it on a stage without production logs first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) it, even with `--override-loss-protection`. You can still change it in place or destroy it.

```ts [infra/logs.ts]
import { cloudwatchLogs } from "@notation/aws/resources";

export const oddJobs = new cloudwatchLogs.CloudWatchLogsLogAnomalyDetector("logs:odd-jobs", {
  config: {
    DetectorName: "shop-jobs",
    LogGroupArnList: ["arn:aws:logs:eu-west-1:123456789012:log-group:/shop/jobs"], // <- exactly one, without :*
    EvaluationFrequency: "FIFTEEN_MIN",
    AnomalyVisibilityTime: 30, // <- days
  },
});
```

**The detector trains before it reports anything.** Deploy doesn't wait for that.

- **Deleting a detector loses its trained model and the anomalies that it found.** Deploy and [`notation destroy`](../../cli/destroy.md) ask you to approve that first. The log events stay.
- To pause a detector, set `Enabled: false`. A new detector always starts, so create it first and pause it with a second deploy.
- `FilterPattern` limits the detector to some events. You can change it, `EvaluationFrequency` and `AnomalyVisibilityTime`, but deploy refuses to remove them.
- `LogGroupArnList`, `DetectorName` and `KmsKeyId` are fixed.
- Deploy refuses a name that a detector of the log group has. If a deploy stops while it creates a detector, the next one refuses the name too. Delete the detector only if that deploy made it.
- Notation doesn't manage the tags of a detector, because AWS's documentation disagrees on how to change them.

The output is `AnomalyDetectorArn`.

## Permissions

For a metric filter, deploy needs `logs:PutMetricFilter`, `logs:DescribeMetricFilters` and `logs:DeleteMetricFilter` on the log group. For a subscription filter, it needs `logs:PutSubscriptionFilter`, `logs:DescribeSubscriptionFilters` and `logs:DeleteSubscriptionFilter`, and `iam:PassRole` on the role in `RoleArn`. For a log stream, it needs `logs:CreateLogStream`, `logs:DescribeLogStreams` and `logs:DeleteLogStream`.

For a destination for other accounts, deploy needs `logs:PutDestination`, `logs:PutDestinationPolicy`, `logs:DescribeDestinations`, `logs:DeleteDestination` and `logs:ListTagsForResource`, `logs:TagResource` and `logs:UntagResource` for tags, and `iam:PassRole` on the role in `RoleArn`. For a delivery, it needs `logs:CreateDelivery`, `logs:GetDelivery`, `logs:DescribeDeliveries`, `logs:UpdateDeliveryConfiguration` and `logs:DeleteDelivery`, and for the policy of a delivery destination `logs:PutDeliveryDestinationPolicy`, `logs:GetDeliveryDestinationPolicy` and `logs:DeleteDeliveryDestinationPolicy`.

For a delivery source or destination, deploy needs `logs:PutDeliverySource`, `logs:GetDeliverySource` and `logs:DeleteDeliverySource`, and the same three actions for `DeliveryDestination`. For a scheduled query, it needs `logs:CreateScheduledQuery`, `logs:GetScheduledQuery`, `logs:UpdateScheduledQuery`, `logs:DeleteScheduledQuery` and `logs:ListTagsForResource`, and `iam:PassRole` for its roles. All of them need `logs:TagResource` and `logs:UntagResource` for tags. A destination with `RoleArn` needs `iam:PassRole` for the role.

For a saved query, deploy needs `logs:PutQueryDefinition`, `logs:DescribeQueryDefinitions` and `logs:DeleteQueryDefinition`. For a resource policy, it needs `logs:PutResourcePolicy`, `logs:DescribeResourcePolicies` and `logs:DeleteResourcePolicy`. For a log anomaly detector, it needs `logs:CreateLogAnomalyDetector`, `logs:GetLogAnomalyDetector`, `logs:ListLogAnomalyDetectors`, `logs:UpdateLogAnomalyDetector` and `logs:DeleteLogAnomalyDetector`.
