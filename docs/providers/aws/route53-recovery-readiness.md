# Route 53 Recovery Readiness

Recovery Readiness is a part of Amazon Application Recovery Controller. It checks whether the replicas of an application, such as those in two regions, are ready to take over from each other.

> **These resources are Untested.** They only follow AWS's documentation. Try them on a stage without production traffic first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) one of them, even with `--override-loss-protection`. You can still destroy them.

| Class                                                                | Manages                        | Status       |
| :------------------------------------------------------------------- | :----------------------------- | :----------- |
| [`Route53RecoveryReadinessCell`](#cells-and-recovery-group)          | A replica, such as a region    | **Untested** |
| [`Route53RecoveryReadinessRecoveryGroup`](#cells-and-recovery-group) | The replicas of an application | **Untested** |
| [`Route53RecoveryReadinessReadinessCheck`](#readiness-check)         | A check of a set of resources  | **Untested** |

Recovery Readiness is an [optional service](./overview.md#optional-services), so install its package first:

```sh [Terminal]
@pm.add("@notation/blueprints-aws-route53-recovery-readiness")
```

Import the classes from the path of the service, `@notation/aws/resources/route53-recovery-readiness`.

`Tags` is an object, such as `{ team: "shop" }`. Deploy removes a tag that isn't in your code. Names have at most 64 letters, digits and `_`, and can't change. Deploy refuses a name that already exists.

## Cells and recovery group

```ts [infra/recovery.ts]
import {
  Route53RecoveryReadinessCell,
  Route53RecoveryReadinessRecoveryGroup,
} from "@notation/aws/resources/route53-recovery-readiness";

export const ireland = new Route53RecoveryReadinessCell("shop:ireland", {
  config: { CellName: "shop_ireland", Cells: [] },
});

export const frankfurt = new Route53RecoveryReadinessCell("shop:frankfurt", {
  config: { CellName: "shop_frankfurt", Cells: [] },
});

export const shop = new Route53RecoveryReadinessRecoveryGroup("shop", {
  config: {
    RecoveryGroupName: "shop",
    Cells: [ireland, frankfurt].map((cell) =>
      cell.outputRef("CellArn").map((arn) => arn!),
    ),
  },
});
```

The type of `CellArn` allows `undefined`, which the inner `.map()` removes. `Cells` has the ARNs of other cells, and is required. A cell can contain cells too, such as the Availability Zones of a region. Each cell can be in only one cell or recovery group. A change replaces the whole list, so a cell that someone added outside Notation is removed from it.

Destroy deletes the cells and the group, and leaves the resources of your application.

## Readiness check

```ts [infra/recovery.ts]
import { Route53RecoveryReadinessReadinessCheck } from "@notation/aws/resources/route53-recovery-readiness";

export const tables = new Route53RecoveryReadinessReadinessCheck(
  "shop:tables",
  {
    config: {
      ReadinessCheckName: "shop_tables",
      ResourceSetName: "shop_tables",
    },
  },
);
```

The resource set lists the resources to compare. Notation can't create it, so create it in AWS first. AWS checks it every minute. `ResourceSetName` can change.

## Permissions

Deploy needs these permissions of `route53-recovery-readiness`:

| Class                                    | Permissions                                                                                 |
| :--------------------------------------- | :------------------------------------------------------------------------------------------ |
| `Route53RecoveryReadinessCell`           | `CreateCell`, `GetCell`, `UpdateCell`, `DeleteCell`                                         |
| `Route53RecoveryReadinessRecoveryGroup`  | `CreateRecoveryGroup`, `GetRecoveryGroup`, `UpdateRecoveryGroup`, `DeleteRecoveryGroup`     |
| `Route53RecoveryReadinessReadinessCheck` | `CreateReadinessCheck`, `GetReadinessCheck`, `UpdateReadinessCheck`, `DeleteReadinessCheck` |

Each class also needs `TagResource` and `UntagResource`. The first readiness check of an account needs `iam:CreateServiceLinkedRole`.
