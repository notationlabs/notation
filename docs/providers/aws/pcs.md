# AWS Parallel Computing Service

AWS Parallel Computing Service (AWS PCS) runs large calculations on a cluster with the Slurm scheduler. People send their jobs to a queue.

> **This resource is Untested.** It only follows AWS's documentation. Try it on a cluster without important jobs first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) it, even with `--override-loss-protection`. You can still destroy it.

| Class                | Manages              | Status       |
| :------------------- | :------------------- | :----------- |
| [`PCSQueue`](#queue) | A queue of a cluster | **Untested** |

AWS PCS is an [optional service](./overview.md#optional-services), so install its package first:

```sh [Terminal]
@pm.add("@notation/blueprints-aws-pcs")
```

Import the class from the path of the service, `@notation/aws/resources/pcs`.

## Queue

Notation doesn't manage clusters or compute node groups, so create them first. This queue runs its jobs on one node group:

```ts [infra/simulations.ts]
import { PCSQueue } from "@notation/aws/resources/pcs";

export const simulations = new PCSQueue("simulations", {
  config: {
    ClusterId: "pcs_a1b2c3d4e5", // ← the ID, and not the name
    QueueName: "simulations",
    ComputeNodeGroupConfigurations: [{ computeNodeGroupId: "pcs_f6g7h8i9j0" }],
    SlurmConfiguration: {
      slurmCustomSettings: [
        { parameterName: "MaxTime", parameterValue: "12:00:00" },
      ],
    },
  },
});
```

- `ClusterId` and `QueueName` can't change. Deploy waits until AWS has finished a create, update or delete.
- To remove all Slurm settings, set `slurmCustomSettings` to an empty list. Deploy refuses to remove `SlurmConfiguration` itself.
- `Tags` is an object. Deploy removes a tag that isn't in your code.

**Destroying the queue ends its running and waiting jobs.** Deploy doesn't check whether it has any. AWS also stops the servers of a node group that is in no other queue. The node group itself stays.

## Permissions

Deploy needs `CreateQueue`, `GetQueue`, `UpdateQueue`, `DeleteQueue`, `ListTagsForResource`, `TagResource` and `UntagResource` of `pcs`.
