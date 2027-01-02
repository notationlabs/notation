# CloudWatch Observability Admin

CloudWatch can forward the telemetry of an account to a dataset. Notation manages the integration, which gives CloudWatch the IAM role for it.

> **This resource is Untested.** It only follows AWS's documentation. Try it on a stage without production traffic first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) it, even with `--override-loss-protection`. You can still destroy it.

| Class | Manages | Status |
| :--- | :--- | :--- |
| [`ObservabilityAdminDatasetIntegration`](#dataset-integration) | The role with which CloudWatch forwards telemetry to a dataset | **Untested** |

CloudWatch Observability Admin is an [optional service](./overview.md#optional-services), so install its package first:

```sh [Terminal]
@pm.add("@notation/blueprints-aws-observabilityadmin")
```

Import the class from the path of the service, `@notation/aws/resources/observabilityadmin`.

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

Deploy needs the permissions `CreateDatasetIntegration`, `GetDatasetIntegration`, `UpdateDatasetIntegration`, `DeleteDatasetIntegration`, `TagResource`, `UntagResource` and `ListTagsForResource` of `observabilityadmin`, and `iam:PassRole` for the role.
