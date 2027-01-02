# AWS Shield Advanced

AWS Shield Advanced protects resources from DDoS attacks. A protection group makes it judge the traffic of several protected resources together.

> **This resource is Untested.** It only follows AWS's documentation. Try it on a stage without production data or traffic first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) it, even with `--override-loss-protection`. You can still destroy it.

| Class                                        | Manages                        | Status       |
| :------------------------------------------- | :----------------------------- | :----------- |
| [`ShieldProtectionGroup`](#protection-group) | A group of protected resources | **Untested** |

Shield is an [optional service](./overview.md#optional-services), so install its package first:

```sh [Terminal]
@pm.add("@notation/blueprints-aws-shield")
```

Import the class from the path of the service, `@notation/aws/resources/shield`.

**The account needs a paid subscription to Shield Advanced.** Notation has no resource for the subscription, or for the protection of a single resource. Set up both in AWS first.

## Protection group

This groups all protected Application Load Balancers, including those that you protect later:

```ts [infra/shield.ts]
import { ShieldProtectionGroup } from "@notation/aws/resources/shield";

export const web = new ShieldProtectionGroup("web", {
  config: {
    ProtectionGroupId: "web",
    Aggregation: "MEAN",
    Pattern: "BY_RESOURCE_TYPE",
    ResourceType: "APPLICATION_LOAD_BALANCER",
  },
});
```

`Pattern` chooses the members:

| `Pattern`            | Members                                                                                    |
| :------------------- | :----------------------------------------------------------------------------------------- |
| `"ALL"`              | All protected resources                                                                    |
| `"BY_RESOURCE_TYPE"` | All protected resources of the type in `ResourceType`                                      |
| `"ARBITRARY"`        | The resources whose ARNs are in `Members`. By default, AWS allows 1,000 of them in a group |

Set `ResourceType` and `Members` only with their own pattern. If you change the pattern, remove the one that no longer applies in the same deploy.

`Aggregation` combines the traffic of the members. `"SUM"` uses the total, `"MEAN"` the average, and `"MAX"` the highest traffic of any member. `Tags` is optional.

`ProtectionGroupId` is the name of the group, and is fixed. To change it, declare another group with a new ID, then remove the old one. Deploy refuses a group that already exists.

**Destroying the group stops Shield from judging its members together.** Each of them keeps its own protection.

## Permissions

Deploy needs `CreateProtectionGroup`, `DescribeProtectionGroup`, `UpdateProtectionGroup`, `DeleteProtectionGroup`, `ListTagsForResource`, `TagResource` and `UntagResource` of `shield`.
