# Amazon Managed Service for Prometheus

Amazon Managed Service for Prometheus stores metrics in a workspace. Notation manages workspaces, their rules and logs, and detectors that find unusual values.

> **These resources are Untested.** They only follow AWS's documentation. Try them on a stage without production traffic first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) one of them, even with `--override-loss-protection`. You can still destroy them.

| Class                                     | Manages                                    | Status       |
| :---------------------------------------- | :----------------------------------------- | :----------- |
| [`AMPRuleGroupsNamespace`](#rules)        | A file of recording and alerting rules     | **Untested** |
| [`AMPWorkspace`](#workspace)              | The store for metrics                      | **Untested** |
| [`AMPAnomalyDetector`](#anomaly-detector) | A query that is checked for unusual values | **Untested** |
| [`AMPLoggingConfiguration`](#logs)        | Logs of problems with rules and alerts     | **Untested** |
| [`AMPQueryLoggingConfiguration`](#logs)   | Logs of expensive queries                  | **Untested** |

Amazon Managed Service for Prometheus is an [optional service](./overview.md#optional-services), so install its package first:

```sh [Terminal]
@pm.add("@notation/blueprints-aws-amp")
```

Import the classes from the path of the service, `@notation/aws/resources/amp`.

Notation has no resource for scrapers, because the scrape configuration can contain passwords and Notation can't protect a secret inside an object. Create scrapers outside Notation.

## Workspace

```ts [infra/metrics.ts]
import { AMPWorkspace } from "@notation/aws/resources/amp";

export const workspace = new AMPWorkspace("metrics", {
  config: { Alias: "shop" },
});
```

**Destroying a workspace deletes its metrics, and you can't undo it.** Scrapers that send metrics to it stay.

`Alias` and `Tags` can change, but deploy refuses to remove `Alias` after you set it. `KmsKeyArn` can't change. The outputs are `WorkspaceId`, `Arn` and `PrometheusEndpoint`.

Notation doesn't manage how long metrics are kept, the limits for labels, the time window for late samples or the offset of rules. Change them in AWS. AWS keeps metrics for 150 days by default.

## Rules

```ts [infra/metrics.ts]
import { AMPRuleGroupsNamespace } from "@notation/aws/resources/amp";

const workspaceId = workspace.outputRef("WorkspaceId");

export const rules = new AMPRuleGroupsNamespace("metrics:shop", {
  config: {
    WorkspaceId: workspaceId,
    RuleGroupsNamespaceName: "shop",
    Data: `groups:
  - name: shop
    rules:
      - alert: ManyErrors
        expr: sum(rate(http_errors_total[5m])) > 1
        for: 10m
`,
  },
});
```

`Data` is the whole rules file in YAML, and a change replaces it. `Tags` is an object, and deploy removes a tag that isn't in your code. Destroy deletes the rules of this namespace.

Notation doesn't manage the alert manager of the workspace. Set up where alerts go outside Notation.

## Anomaly detector

A detector learns what the result of a query normally is, and marks values that differ:

```ts [infra/metrics.ts]
import { AMPAnomalyDetector } from "@notation/aws/resources/amp";

export const orders = new AMPAnomalyDetector("metrics:orders", {
  config: {
    WorkspaceId: workspaceId,
    Alias: "orders",
    Configuration: {
      randomCutForest: { query: "sum(rate(orders_total[5m]))" },
    },
    MissingDataAction: { skip: true },
  },
});
```

The query must use an aggregation such as `sum` or `avg`. It runs every 60 seconds, unless you set `EvaluationIntervalInSeconds`.

`WorkspaceId` and `Alias` can't change. **AWS trains the detector again after every other change**, except a change of `Tags`. Deploy refuses to remove `MissingDataAction` or `Labels` after you set it.

## Logs

```ts [infra/metrics.ts]
import {
  AMPLoggingConfiguration,
  AMPQueryLoggingConfiguration,
} from "@notation/aws/resources/amp";

const logGroupArn =
  "arn:aws:logs:eu-west-1:123456789012:log-group:/aws/vendedlogs/metrics:*";

export const logs = new AMPLoggingConfiguration("metrics:logs", {
  config: { WorkspaceId: workspaceId, LogGroupArn: logGroupArn },
});

export const slowQueries = new AMPQueryLoggingConfiguration("metrics:queries", {
  config: {
    WorkspaceId: workspaceId,
    Destinations: [
      {
        cloudWatchLogs: { logGroupArn },
        filters: { qspThreshold: 1_000_000 },
      },
    ],
  },
});
```

The log group must exist, and its ARN must end in `:*`. A name that starts with `/aws/vendedlogs/` avoids the size limit of the CloudWatch Logs resource policy. A query is logged if it reads more samples than `qspThreshold`. `Destinations` has exactly one entry.

A workspace has one configuration of each kind, and deploy refuses to take over one that exists. Destroy stops the logs, and leaves the log group.

## Permissions

Deploy waits until AWS has applied each change. It needs these permissions of `aps`:

| Class                          | Permissions                                                                                                                                       |
| :----------------------------- | :------------------------------------------------------------------------------------------------------------------------------------------------ |
| `AMPRuleGroupsNamespace`       | `CreateRuleGroupsNamespace`, `DescribeRuleGroupsNamespace`, `PutRuleGroupsNamespace`, `DeleteRuleGroupsNamespace`, `TagResource`, `UntagResource` |
| `AMPWorkspace`                 | `CreateWorkspace`, `DescribeWorkspace`, `UpdateWorkspaceAlias`, `DeleteWorkspace`, `TagResource`, `UntagResource`                                 |
| `AMPAnomalyDetector`           | `CreateAnomalyDetector`, `DescribeAnomalyDetector`, `PutAnomalyDetector`, `DeleteAnomalyDetector`, `TagResource`, `UntagResource`                 |
| `AMPLoggingConfiguration`      | `CreateLoggingConfiguration`, `DescribeLoggingConfiguration`, `UpdateLoggingConfiguration`, `DeleteLoggingConfiguration`                          |
| `AMPQueryLoggingConfiguration` | `CreateQueryLoggingConfiguration`, `DescribeQueryLoggingConfiguration`, `UpdateQueryLoggingConfiguration`, `DeleteQueryLoggingConfiguration`      |

With `KmsKeyArn`, a workspace also needs `CreateGrant` and `DescribeKey` of `kms`.

Both kinds of logs also need `CreateLogDelivery`, `GetLogDelivery`, `UpdateLogDelivery`, `DeleteLogDelivery`, `ListLogDeliveries`, `PutResourcePolicy`, `DescribeResourcePolicies` and `DescribeLogGroups` of `logs`.
