# Amazon CloudWatch

A resource metrics configuration turns on detailed metrics for an AWS resource that you already have. An alarm mute rule keeps alarms quiet at planned times.

> **These resources are Untested.** They only follow AWS's documentation. Try them on a stage without production resources first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) them, even with `--override-loss-protection`. You can still destroy them.

| Class | Manages | Status |
| :--- | :--- | :--- |
| [`CloudWatchResourceMetricsConfiguration`](#resource-metrics-configuration) | Which detailed metrics CloudWatch collects for a resource | **Untested** |
| [`CloudWatchAlarmMuteRule`](#alarm-mute-rule) | When alarms don't run their actions | **Untested** |

CloudWatch is an [optional service](./overview.md#optional-services), so install its package first:

```sh [Terminal]
@pm.add("@notation/blueprints-aws-cloudwatch")
```

## Resource metrics configuration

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
