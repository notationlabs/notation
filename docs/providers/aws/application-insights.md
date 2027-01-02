# CloudWatch Application Insights

CloudWatch Application Insights watches the resources of an application, and reports problems that it finds in their metrics and logs.

> **These resources are Untested.** They only follow AWS's documentation. Try them on a stage without production traffic first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) one of them, even with `--override-loss-protection`. You can still destroy them.

| Class                                            | Manages                                                          | Status       |
| :----------------------------------------------- | :--------------------------------------------------------------- | :----------- |
| [`ApplicationInsightsApplication`](#application) | The monitoring of a resource group or an account                 | **Untested** |
| [`ApplicationInsightsComponent`](#component)     | Resources that are monitored as one                              | **Untested** |
| [`ApplicationInsightsLogPattern`](#log-pattern)  | An expression to find in the logs                                | **Untested** |
| [`ApplicationInsightsWorkload`](#workload)       | The monitoring of a workload, such as a database, on a component | **Untested** |

Application Insights is an [optional service](./overview.md#optional-services), so install its package first:

```sh [Terminal]
@pm.add("@notation/blueprints-aws-application-insights")
```

Import the classes from the path of the service, `@notation/aws/resources/application-insights`.

## Application

```ts [infra/monitoring.ts]
import { ApplicationInsightsApplication } from "@notation/aws/resources/application-insights";

export const shop = new ApplicationInsightsApplication("shop", {
  config: {
    ResourceGroupName: "shop",
    AutoConfigEnabled: true,
    CWEMonitorEnabled: true,
  },
});
```

The resource group must exist. To monitor the whole account, set `GroupingType` to `"ACCOUNT_BASED"`, and `ResourceGroupName` to any name.

| Parameter                 | Description                                                                                     |
| :------------------------ | :---------------------------------------------------------------------------------------------- |
| `ResourceGroupName`       | Required. Can't change                                                                          |
| `AutoConfigEnabled`       | Configures the resources that aren't monitored yet                                              |
| `CWEMonitorEnabled`       | Listens to events such as a terminated instance                                                 |
| `OpsCenterEnabled`        | Creates an OpsItem for each problem                                                             |
| `OpsItemSNSTopicArn`      | The SNS topic for updates of an OpsItem                                                         |
| `SNSNotificationArn`      | The SNS topic for problems                                                                      |
| `AttachMissingPermission` | Attaches the managed policies for Systems Manager and CloudWatch to the roles of your instances |
| `AutoCreate`              | Applies the recommended settings once, on create. Can't change                                  |
| `GroupingType`            | `"ACCOUNT_BASED"`, or leave it out for a resource group. Can't change                           |

To turn off a setting, set it to `false`. Deploy refuses to remove a setting or a topic once it is set. Notation doesn't manage the tags of an application.

**Destroy deletes the components, log patterns and monitoring settings of the application**, including those that Notation doesn't manage. It leaves your resources as they are. It also leaves the policies that `AttachMissingPermission` attached, so detach them yourself.

## Component

```ts [infra/monitoring.ts]
import { ApplicationInsightsComponent } from "@notation/aws/resources/application-insights";

export const web = new ApplicationInsightsComponent("shop:web", {
  config: {
    ResourceGroupName: shop.outputRef("ResourceGroupName"),
    ComponentName: "web",
    ResourceList: [
      "arn:aws:ec2:eu-west-1:123456789012:instance/i-0123456789abcdef0",
      "arn:aws:ec2:eu-west-1:123456789012:instance/i-0fedcba9876543210",
    ],
  },
});
```

**A component only groups resources.** Notation doesn't manage whether it is monitored, its tier or its settings. Use `AutoConfigEnabled` of the application, or set them in AWS. `ResourceList` can change, and the names can't. Destroy removes the group and its monitors, and leaves the resources.

## Log pattern

```ts [infra/monitoring.ts]
import { ApplicationInsightsLogPattern } from "@notation/aws/resources/application-insights";

export const paymentFailed = new ApplicationInsightsLogPattern(
  "shop:payment-failed",
  {
    config: {
      ResourceGroupName: shop.outputRef("ResourceGroupName"),
      PatternSetName: "payments",
      PatternName: "payment-failed",
      Pattern: "PaymentFailed",
      Rank: 100,
    },
  },
);
```

`Pattern` has at most 50 characters, and can't look ahead or refer back. Patterns with a lower `Rank`, from 1 to 1,000,000, match first. Both can change, and the names can't.

## Workload

```ts [infra/monitoring.ts]
import { ApplicationInsightsWorkload } from "@notation/aws/resources/application-insights";

export const database = new ApplicationInsightsWorkload("shop:database", {
  config: {
    ResourceGroupName: shop.outputRef("ResourceGroupName"),
    ComponentName: web.outputRef("ComponentName"),
    WorkloadName: "orders",
    Tier: "MYSQL",
    Configuration: JSON.stringify({
      alarmMetrics: [{ alarmMetricName: "mysql_up", monitor: true }],
    }),
  },
});
```

`Configuration` is a JSON string of at most 10,000 characters. **Don't put a password in it**, because the state stores it as plain text. Refer to a secret by its name instead.

`WorkloadName`, `Tier` and `Configuration` can change, but deploy refuses to remove them once they are set. Only some components accept a workload. If each deploy plans the same change of `Configuration`, write it in the format that AWS returns.

## Permissions

Deploy needs these permissions of `applicationinsights`:

| Class                            | Permissions                                                                          |
| :------------------------------- | :----------------------------------------------------------------------------------- |
| `ApplicationInsightsApplication` | `CreateApplication`, `DescribeApplication`, `UpdateApplication`, `DeleteApplication` |
| `ApplicationInsightsComponent`   | `CreateComponent`, `DescribeComponent`, `UpdateComponent`, `DeleteComponent`         |
| `ApplicationInsightsLogPattern`  | `CreateLogPattern`, `DescribeLogPattern`, `UpdateLogPattern`, `DeleteLogPattern`     |
| `ApplicationInsightsWorkload`    | `AddWorkload`, `DescribeWorkload`, `UpdateWorkload`, `RemoveWorkload`                |

The first application of an account also needs `iam:CreateServiceLinkedRole`.
