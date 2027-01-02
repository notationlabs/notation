# AWS Clean Rooms

In AWS Clean Rooms, companies analyze their data together without showing each other the raw tables. Notation manages your membership of a collaboration, and the rules for how others can use your tables. Create the collaboration and the tables outside Notation.

> **These resources are Untested.** They only follow AWS's documentation. Try them on a stage without production traffic first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) one of them, even with `--override-loss-protection`. You can still destroy them.

| Class                                                                 | Manages                                                   | Status       |
| :-------------------------------------------------------------------- | :-------------------------------------------------------- | :----------- |
| [`CleanRoomsMembership`](#membership)                                 | Your account's place in a collaboration                   | **Untested** |
| [`CleanRoomsConfiguredTableAnalysisRule`](#analysis-rules)            | The queries that a table allows                           | **Untested** |
| [`CleanRoomsConfiguredTableAssociationAnalysisRule`](#analysis-rules) | Who can receive results from a table in one collaboration | **Untested** |
| [`CleanRoomsIntermediateTableAnalysisRule`](#analysis-rules)          | The queries that an intermediate table allows             | **Untested** |
| [`CleanRoomsPrivacyBudgetTemplate`](#privacy-budget)                  | How much a collaboration can learn about single users     | **Untested** |

AWS Clean Rooms is an [optional service](./overview.md#optional-services), so install its package first:

```sh [Terminal]
@pm.add("@notation/blueprints-aws-cleanrooms")
```

Import the classes from the path of the service, `@notation/aws/resources/cleanrooms`.

## Membership

```ts [infra/research.ts]
import { CleanRoomsMembership } from "@notation/aws/resources/cleanrooms";

export const membership = new CleanRoomsMembership("research", {
  config: {
    CollaborationId: "11111111-2222-3333-4444-555555555555",
    QueryLogStatus: "ENABLED",
  },
});
```

**A membership that you delete can't be created again.** Your account leaves the collaboration and can't rejoin. If your account pays for the queries, nobody can run queries in the collaboration any more. The creator of a collaboration can't delete its own membership without deleting the collaboration. Delete everything else in the membership first.

| Parameter                       | Description                                                   |
| :------------------------------ | :------------------------------------------------------------ |
| `CollaborationId`               | Required. Can't change                                        |
| `QueryLogStatus`                | Required. `"ENABLED"` or `"DISABLED"`                         |
| `JobLogStatus`                  | `"ENABLED"` or `"DISABLED"`, which is the default             |
| `DefaultResultConfiguration`    | The S3 bucket, format and role for the results of queries     |
| `DefaultJobResultConfiguration` | The S3 bucket and role for the results of jobs                |
| `PaymentConfiguration`          | The costs that your account agrees to pay                     |
| `IsMetricsEnabled`              | Sends metrics to CloudWatch. `false` by default. Can't change |
| `Tags`                          | An object. Deploy removes a tag that isn't in your code       |

Deploy refuses to remove `DefaultResultConfiguration`, `DefaultJobResultConfiguration` and `PaymentConfiguration` once they are set, because AWS doesn't document how.

## Analysis rules

This rule lets others count the customers of a table, but only in groups of at least 100:

```ts [infra/research.ts]
import { CleanRoomsConfiguredTableAnalysisRule } from "@notation/aws/resources/cleanrooms";

export const customers = new CleanRoomsConfiguredTableAnalysisRule(
  "research:customers",
  {
    config: {
      ConfiguredTableId: "66666666-7777-8888-9999-000000000000",
      Type: "AGGREGATION",
      Policy: {
        v1: {
          aggregation: {
            aggregateColumns: [
              { columnNames: ["customer_id"], function: "COUNT_DISTINCT" },
            ],
            joinColumns: ["customer_id"],
            dimensionColumns: ["country"],
            scalarFunctions: [],
            outputConstraints: [
              {
                columnName: "customer_id",
                minimum: 100,
                type: "COUNT_DISTINCT",
              },
            ],
          },
        },
      },
    },
  },
);
```

`Type` is `"AGGREGATION"`, `"LIST"` or `"CUSTOM"`. `Policy.v1` has one member with the matching name, such as `list`. `Policy` can change, and the other parameters can't. Deploy refuses a rule that already exists.

`CleanRoomsConfiguredTableAssociationAnalysisRule` also takes the `MembershipId` and the `ConfiguredTableAssociationId`. It limits who can receive results and run further analyses in one collaboration.

`CleanRoomsIntermediateTableAnalysisRule` takes the `MembershipId` and the `IntermediateTableId`. Its type is always `"CUSTOM"`. Only the owner of the table can manage it. Nobody can query the table after you delete its rule.

## Privacy budget

```ts [infra/research.ts]
import { CleanRoomsPrivacyBudgetTemplate } from "@notation/aws/resources/cleanrooms";

export const budget = new CleanRoomsPrivacyBudgetTemplate("research:budget", {
  config: {
    MembershipId: membership.outputRef("MembershipId"),
    PrivacyBudgetType: "DIFFERENTIAL_PRIVACY",
    AutoRefresh: "CALENDAR_MONTH",
    Parameters: {
      differentialPrivacy: { epsilon: 3, usersNoisePerQuery: 30 },
    },
  },
});
```

Use only `"DIFFERENTIAL_PRIVACY"`. Notation doesn't support the other type, `"ACCESS_BUDGET"`, because AWS can't update the table that it applies to. `Parameters` and `Tags` can change. AWS refuses a lower budget once someone has queried the data. Deploy doesn't notice a change of `AutoRefresh` outside Notation.

**After a delete, you can't see the usage logs of the budget.** Tables with differential privacy can't be queried until there is a new budget.

## Permissions

Deploy needs the `Create`, `Get`, `Update` and `Delete` permissions of `cleanrooms` for each kind of resource, such as `CreateMembership`. For tags, it needs `ListTagsForResource`, `TagResource` and `UntagResource`. A membership that names a role also needs `iam:PassRole` for it.
