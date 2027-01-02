# AWS Batch

AWS Batch runs jobs in containers, and starts a job when the compute that it needs is free. A consumable resource makes jobs also wait for something else that is limited, such as the licenses of a program.

> **This resource is Untested.** It only follows AWS's documentation. Try it on a stage without production traffic first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) it, even with `--override-loss-protection`. You can still change it in place or destroy it.

| Class                                             | Manages                          | Status       |
| :------------------------------------------------ | :------------------------------- | :----------- |
| [`BatchConsumableResource`](#consumable-resource) | A limited supply that jobs share | **Untested** |

AWS Batch is an [optional service](./overview.md#optional-services), so install its package first:

```sh [Terminal]
@pm.add("@notation/blueprints-aws-batch")
```

Notation has no resource for job definitions, job queues or compute environments. Create them outside Notation.

## Consumable resource

Import the class from the path of the service, `@notation/aws/resources/batch`. With these 10 licenses, at most 10 jobs that each need one can run at a time:

```ts [infra/rendering.ts]
import { BatchConsumableResource } from "@notation/aws/resources/batch";

export const licenses = new BatchConsumableResource("licenses", {
  config: {
    ConsumableResourceName: "render-licenses",
    TotalQuantity: 10,
    ResourceType: "REPLENISHABLE",
  },
});
```

Name the resource in `consumableResourceProperties` of a job definition to make its jobs use it.

| Parameter                | Description                                                                                                                  |
| :----------------------- | :--------------------------------------------------------------------------------------------------------------------------- |
| `ConsumableResourceName` | Required. Can't change                                                                                                       |
| `TotalQuantity`          | Required. How much there is in total                                                                                         |
| `ResourceType`           | `"REPLENISHABLE"` if a job gives its share back when it ends, or `"NON_REPLENISHABLE"` if the share is used up. Can't change |
| `Tags`                   | An object with a value for each key                                                                                          |

**Deploy sets the total to the value in your code.** If you add to the total outside Notation, the next deploy takes it back.

Deploy looks for a resource with the same name first, and fails if there is one. If someone else creates it at the same moment, deploy could take it over.

Deploy needs `batch:CreateConsumableResource`, `batch:DescribeConsumableResource`, `batch:ListConsumableResources`, `batch:UpdateConsumableResource` and `batch:DeleteConsumableResource`. With `Tags`, it also needs `batch:TagResource` and `batch:UntagResource`.
