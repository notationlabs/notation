# CloudWatch Observability Admin

CloudWatch Observability Admin decides which logs, metrics and traces CloudWatch collects. Notation manages the rules that turn on telemetry for your AWS resources, the connection to Microsoft Azure, and the integration that forwards telemetry to a dataset.

> **These resources are Untested.** They only follow AWS's documentation. Try them on a stage without production data or traffic first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) one of them, even with `--override-loss-protection`. You can still destroy them.

| Class | Manages | Status |
| :--- | :--- | :--- |
| [`ObservabilityAdminTelemetryRule`](#telemetry-rule) | The telemetry of matching AWS resources | **Untested** |
| [`ObservabilityAdminConnector`](#azure-connector) | The connection to Microsoft Azure | **Untested** |
| [`ObservabilityAdminDatasetIntegration`](#dataset-integration) | The role with which CloudWatch forwards telemetry to a dataset | **Untested** |

CloudWatch Observability Admin is an [optional service](./overview.md#optional-services), so install its package first:

```sh [Terminal]
@pm.add("@notation/blueprints-aws-observabilityadmin")
```

Import the classes from the path of the service, `@notation/aws/resources/observabilityadmin`.

Notation has no resource for telemetry pipelines, because their configuration is one text that can contain passwords and tokens, and state would store it as plain text.

## Telemetry rule

This rule turns on flow logs for every VPC in the account and region:

```ts [infra/observability.ts]
import { ObservabilityAdminTelemetryRule } from "@notation/aws/resources/observabilityadmin";

export const flowLogs = new ObservabilityAdminTelemetryRule(
  "observability:flow-logs",
  {
    config: {
      RuleName: "vpc-flow-logs",
      Rule: {
        ResourceType: "AWS::EC2::VPC",
        TelemetryType: "Logs",
        TelemetrySourceTypes: ["VPC_FLOW_LOGS"],
        DestinationConfiguration: {
          DestinationType: "cloud-watch-logs",
          DestinationPattern: "/aws/vpc/<resourceId>",
          RetentionInDays: 30,
          VPCFlowLogParameters: {
            TrafficType: "ALL",
            MaxAggregationInterval: 60,
          },
        },
      },
    },
  },
);
```

AWS charges for the logs that the rule collects. Set `Rule.Regions` or `Rule.AllRegions` to copy the rule to other regions, and deploy it in its home region. Deploy doesn't wait for the copies, so check them in AWS.

Deploy can change `Rule` and `Tags`, but not `RuleName`. **Destroying the rule doesn't turn off telemetry that is already on.** It only stops for new resources.

The name must be unique, and deploy refuses a rule that already exists. If someone else creates a rule with the same name just before deploy does, deploy can take it over, and a later destroy removes it.

## Azure connector

```ts [infra/observability.ts]
import { ObservabilityAdminConnector } from "@notation/aws/resources/observabilityadmin";

export const azure = new ObservabilityAdminConnector("observability:azure", {
  config: {
    Name: "shop-azure",
    RoleArn: "arn:aws:iam::123456789012:role/azure-telemetry",
    ConnectorConfiguration: {
      Azure: {
        TenantIdentifier: "11111111-2222-3333-4444-555555555555",
        ClientIdentifier: "66666666-7777-8888-9999-000000000000",
      },
    },
  },
});
```

The role must trust `observabilityadmin.amazonaws.com`. AWS doesn't check on create that the role or the access to Azure works. An account can have one connector for each Azure tenant and region.

Only `Tags` can change. AWS refuses to delete a connector that a pipeline uses. After a delete, the roles, the log group and the resources in Azure remain.

## Dataset integration

```ts [infra/observability.ts]
import { ObservabilityAdminDatasetIntegration } from "@notation/aws/resources/observabilityadmin";

export const telemetry = new ObservabilityAdminDatasetIntegration(
  "observability:dataset",
  {
    config: {
      RoleArn: "arn:aws:iam::123456789012:role/telemetry-dataset",
    },
  },
);
```

**An account can have one dataset integration per Region.** Deploy fails if the Region already has one. Deploy can change `RoleArn` and `Tags`. After a delete, CloudWatch no longer forwards telemetry to the dataset.

## Permissions

| Resource | Permissions of `observabilityadmin` |
| :--- | :--- |
| Telemetry rule | `CreateTelemetryRule`, `GetTelemetryRule`, `ListTelemetryRules`, `UpdateTelemetryRule`, `DeleteTelemetryRule` |
| Azure connector | `CreateConnector`, `GetConnector`, `DeleteConnector`, and `iam:PassRole` for the role |
| Dataset integration | `CreateDatasetIntegration`, `GetDatasetIntegration`, `UpdateDatasetIntegration`, `DeleteDatasetIntegration`, and `iam:PassRole` for the role |

All of them also need `ListTagsForResource`, `TagResource` and `UntagResource`.
