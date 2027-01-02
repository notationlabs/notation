# Amazon CloudWatch Synthetics

CloudWatch Synthetics runs scripts, called canaries, that check your site on a schedule. A group shows several canaries together.

> **This resource is Untested.** It only follows AWS's documentation. Try it on a stage without production data or traffic first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) it, even with `--override-loss-protection`. You can still destroy it.

| Class                                                      | Manages                     | Status       |
| :--------------------------------------------------------- | :-------------------------- | :----------- |
| [`CloudWatchSyntheticsGroupMembership`](#group-membership) | A canary's place in a group | **Untested** |

CloudWatch Synthetics is an [optional service](./overview.md#optional-services), so install its package first:

```sh [Terminal]
@pm.add("@notation/blueprints-aws-synthetics")
```

Import the class from the path of the service, `@notation/aws/resources/synthetics`.

Notation doesn't manage canaries or groups. Create them outside Notation.

## Group membership

```ts [infra/monitoring.ts]
import { CloudWatchSyntheticsGroupMembership } from "@notation/aws/resources/synthetics";

export const checkout = new CloudWatchSyntheticsGroupMembership(
  "canaries:checkout",
  {
    config: {
      GroupIdentifier: "abcd1234",
      ResourceArn: "arn:aws:synthetics:eu-west-1:123456789012:canary:checkout",
    },
  },
);
```

`GroupIdentifier` is the ID of the group, and `ResourceArn` is the ARN of the canary. Both are required and can't change. Deploy to the region of the canary. A group can have 10 canaries.

Deploy refuses a canary that is already in the group. If someone else adds the same canary while deploy runs, deploy might take over the membership. Destroy then removes the canary from the group. The canary itself stays.

## Permissions

Deploy needs `AssociateResource`, `ListGroupResources` and `DisassociateResource` of `synthetics`.
