# Amazon CloudWatch

A resource metrics configuration turns on detailed metrics for an AWS resource that you already have.

> **This resource is Untested.** It only follows AWS's documentation. Try it on a stage without production resources first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) it, even with `--override-loss-protection`. You can still destroy it.

| Class | Manages | Status |
| :--- | :--- | :--- |
| [`CloudWatchResourceMetricsConfiguration`](#resource-metrics-configuration) | Which detailed metrics CloudWatch collects for a resource | **Untested** |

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
