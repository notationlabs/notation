# Amazon Managed Service for Prometheus

Amazon Managed Service for Prometheus stores metrics in a workspace. Notation manages the rules, alerts and logs of a workspace that you already have.

> **These resources are Untested.** They only follow AWS's documentation. Try them on a stage without production traffic first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) one of them, even with `--override-loss-protection`. You can still destroy them.

| Class                                         | Manages                                | Status       |
| :-------------------------------------------- | :------------------------------------- | :----------- |
| [`AMPRuleGroupsNamespace`](#rules)            | A file of recording and alerting rules | **Untested** |
| [`AMPAlertManagerDefinition`](#alert-manager) | Where the alerts go                    | **Untested** |
| [`AMPLoggingConfiguration`](#logs)            | Logs of problems with rules and alerts | **Untested** |
| [`AMPQueryLoggingConfiguration`](#logs)       | Logs of expensive queries              | **Untested** |

Amazon Managed Service for Prometheus is an [optional service](./overview.md#optional-services), so install its package first:

```sh [Terminal]
@pm.add("@notation/blueprints-aws-amp")
```

Import the classes from the path of the service, `@notation/aws/resources/amp`.

## Rules

```ts [infra/metrics.ts]
import { AMPRuleGroupsNamespace } from "@notation/aws/resources/amp";

const workspaceId = "ws-11111111-2222-3333-4444-555555555555";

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

## Alert manager

```ts [infra/metrics.ts]
import { AMPAlertManagerDefinition } from "@notation/aws/resources/amp";

export const alerts = new AMPAlertManagerDefinition("metrics:alerts", {
  config: {
    WorkspaceId: workspaceId,
    Data: `alertmanager_config: |
  route:
    receiver: team
  receivers:
    - name: team
      sns_configs:
        - topic_arn: arn:aws:sns:eu-west-1:123456789012:alerts
          sigv4:
            region: eu-west-1
`,
  },
});
```

A workspace has one definition. Deploy refuses to take over one that exists. Alerts can only go to SNS topics in the same account. **Don't put credentials in `Data`**, because the state stores it as plain text.

Destroy deletes the definition, and the workspace then sends no alerts.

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
| `AMPAlertManagerDefinition`    | `CreateAlertManagerDefinition`, `DescribeAlertManagerDefinition`, `PutAlertManagerDefinition`, `DeleteAlertManagerDefinition`                     |
| `AMPLoggingConfiguration`      | `CreateLoggingConfiguration`, `DescribeLoggingConfiguration`, `UpdateLoggingConfiguration`, `DeleteLoggingConfiguration`                          |
| `AMPQueryLoggingConfiguration` | `CreateQueryLoggingConfiguration`, `DescribeQueryLoggingConfiguration`, `UpdateQueryLoggingConfiguration`, `DeleteQueryLoggingConfiguration`      |

Both kinds of logs also need `CreateLogDelivery`, `GetLogDelivery`, `UpdateLogDelivery`, `DeleteLogDelivery`, `ListLogDeliveries`, `PutResourcePolicy`, `DescribeResourcePolicies` and `DescribeLogGroups` of `logs`.
