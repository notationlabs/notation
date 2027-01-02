# Amazon AppFlow

Amazon AppFlow copies data between AWS and services such as Salesforce. A flow says where the data comes from, where it goes, and how each field is mapped.

> **This resource is Untested.** It only follows AWS's documentation. Try it on a stage without production data or traffic first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) it, even with `--override-loss-protection`. You can still destroy it.

| Class                  | Manages                                   | Status       |
| :--------------------- | :---------------------------------------- | :----------- |
| [`AppflowFlow`](#flow) | A transfer from a source to a destination | **Untested** |

AppFlow is an [optional service](./overview.md#optional-services), so install its package first:

```sh [Terminal]
@pm.add("@notation/blueprints-aws-appflow")
```

Import the class from the path of the service, `@notation/aws/resources/appflow`.

Notation doesn't manage connector profiles, which hold the sign-in details of a service. Create them in AppFlow.

## Flow

This flow copies files from one S3 bucket to another:

```ts [infra/flows.ts]
import { AppflowFlow } from "@notation/aws/resources/appflow";

export const orders = new AppflowFlow("appflow:orders", {
  config: {
    FlowName: "shop-orders",
    TriggerConfig: { triggerType: "OnDemand" },
    SourceFlowConfig: {
      connectorType: "S3",
      sourceConnectorProperties: {
        S3: { bucketName: "shop-orders", bucketPrefix: "incoming" },
      },
    },
    DestinationFlowConfigList: [
      {
        connectorType: "S3",
        destinationConnectorProperties: { S3: { bucketName: "shop-archive" } },
      },
    ],
    Tasks: [
      {
        sourceFields: ["id"],
        connectorOperator: { S3: "PROJECTION" },
        taskType: "Filter",
      },
      {
        sourceFields: ["id"],
        connectorOperator: { S3: "NO_OP" },
        destinationField: "id",
        taskType: "Map",
      },
    ],
  },
});
```

**Deploy never starts or stops a flow.** AppFlow creates a scheduled or event-triggered flow as a draft, so activate it in AppFlow. Run an on-demand flow there too.

Deploy refuses a change of `FlowName` and `KmsArn`, and fails if the name already exists. It also refuses to remove `MetadataCatalogConfig`, because it isn't known whether AppFlow then stops cataloging the data. If each deploy plans the same change, AppFlow returns the setting in another form. Copy that form to your code.

State stores the whole configuration as plain text. Don't put a secret in `customProperties`.

AppFlow refuses to delete an active scheduled flow. Deactivate it first. The transferred data stays.

## Permissions

Deploy needs `CreateFlow`, `DescribeFlow`, `UpdateFlow`, `DeleteFlow`, `TagResource` and `UntagResource` of `appflow`. A flow with a connector profile also needs `appflow:UseConnectorProfile`, and one with a role needs `iam:PassRole`.
