# AWS Clean Rooms

In AWS Clean Rooms, companies analyze their data together without showing each other the raw tables. Notation manages collaborations, memberships and tables, and the rules for how others can use your tables.

> **These resources are Untested.** They only follow AWS's documentation. Try them on a stage without production traffic first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) one of them, even with `--override-loss-protection`. You can still destroy them.

| Class                                                                 | Manages                                                   | Status       |
| :-------------------------------------------------------------------- | :-------------------------------------------------------- | :----------- |
| [`CleanRoomsCollaboration`](#collaboration)                           | A place where companies analyze data together             | **Untested** |
| [`CleanRoomsMembership`](#membership)                                 | Your account's place in a collaboration                   | **Untested** |
| [`CleanRoomsConfiguredTable`](#tables)                                | A table, and the columns that others can use              | **Untested** |
| [`CleanRoomsConfiguredTableAssociation`](#tables)                     | Makes a table available in a collaboration                | **Untested** |
| [`CleanRoomsConfiguredTableAnalysisRule`](#analysis-rules)            | The queries that a table allows                           | **Untested** |
| [`CleanRoomsConfiguredTableAssociationAnalysisRule`](#analysis-rules) | Who can receive results from a table in one collaboration | **Untested** |
| [`CleanRoomsAnalysisTemplate`](#analysis-template)                    | A PySpark job that members can run                        | **Untested** |
| [`CleanRoomsIntermediateTable`](#intermediate-table)                  | A table with the saved results of an analysis             | **Untested** |
| [`CleanRoomsIntermediateTableAnalysisRule`](#analysis-rules)          | The queries that an intermediate table allows             | **Untested** |
| [`CleanRoomsPrivacyBudgetTemplate`](#privacy-budget)                  | How much a collaboration can learn about single users     | **Untested** |
| [`CleanRoomsIdNamespaceAssociation`](#id-mapping)                     | Makes an ID namespace of Entity Resolution available      | **Untested** |
| [`CleanRoomsIdMappingTable`](#id-mapping)                             | Matches the IDs of two members                            | **Untested** |
| [`CleanRoomsConfiguredAudienceModelAssociation`](#audience-model)     | Makes an audience model available                         | **Untested** |

AWS Clean Rooms is an [optional service](./overview.md#optional-services), so install its package first:

```sh [Terminal]
@pm.add("@notation/blueprints-aws-cleanrooms")
```

Import the classes from the path of the service, `@notation/aws/resources/cleanrooms`.

## Collaboration

```ts [infra/research.ts]
import { CleanRoomsCollaboration } from "@notation/aws/resources/cleanrooms";

export const collaboration = new CleanRoomsCollaboration("research:shared", {
  config: {
    CollaborationName: "Shared research",
    CreatorDisplayName: "Shop",
    CreatorMemberAbilities: ["CAN_QUERY"],
    QueryLogStatus: "ENABLED",
    Members: [
      {
        accountId: "123456789012",
        displayName: "Publisher",
        memberAbilities: ["CAN_RECEIVE_RESULTS"],
      },
    ],
  },
});
```

Your own account also needs a [membership](#membership). Each other member creates a membership in their own account.

**After you delete a collaboration, no member can run queries or receive results in it.**

Deploy can change `CollaborationName`, `Description`, `AnalyticsEngine` and `Tags`. Everything else is fixed. Members and their abilities can change only in AWS, with a change request that the members approve. Deploy doesn't notice such a change, so keep the old values in your code.

AWS can switch `AnalyticsEngine` only from `"CLEAN_ROOMS_SQL"` to `"SPARK"`. It no longer accepts `"CLEAN_ROOMS_SQL"` in an update, and deploy sends the engine with each update. So use `"SPARK"`, or leave the engine out.

AWS doesn't document how it reports a collaboration that was deleted. If someone deletes it outside Notation, deploy might fail with an access error.

## Membership

```ts [infra/research.ts]
import { CleanRoomsMembership } from "@notation/aws/resources/cleanrooms";

export const membership = new CleanRoomsMembership("research", {
  config: {
    CollaborationId: collaboration.outputRef("CollaborationId"),
    QueryLogStatus: "ENABLED",
  },
});
```

**A membership that you delete can't be created again.** Your account leaves the collaboration and can't rejoin. If your account pays for the queries, nobody can run queries in the collaboration any more. Delete everything else in the membership first.

**Destroy can't remove a collaboration together with your own membership in it**, as in this example. AWS lets the creator leave only by deleting the collaboration, but destroy deletes the membership first, because it depends on the collaboration. AWS refuses that, so destroy fails and keeps both. To remove them:

1. Delete the collaboration in AWS. After that, no member can run queries or receive results in it.
2. Run `notation destroy` again.

AWS doesn't document how it answers requests for a collaboration that was deleted, so the second destroy might still fail with an access error.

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

## Tables

A configured table says which columns others can use. An association makes the table available in one collaboration:

```ts [infra/research.ts]
import {
  CleanRoomsConfiguredTable,
  CleanRoomsConfiguredTableAssociation,
} from "@notation/aws/resources/cleanrooms";

export const table = new CleanRoomsConfiguredTable("research:customer-table", {
  config: {
    ConfiguredTableName: "customers",
    TableReference: {
      glue: { databaseName: "shop", tableName: "customers" },
    },
    AllowedColumns: ["customer_id", "country"],
    AnalysisMethod: "DIRECT_QUERY",
  },
});

export const association = new CleanRoomsConfiguredTableAssociation(
  "research:customer-association",
  {
    config: {
      MembershipId: membership.outputRef("MembershipId"),
      ConfiguredTableId: table.outputRef("ConfiguredTableId"),
      ConfiguredTableAssociationName: "customers",
      RoleArn: "arn:aws:iam::123456789012:role/clean-rooms",
    },
  },
);
```

`TableReference` has exactly one member, which is `glue`, `athena`, `snowflake` or `databricks`. For Snowflake, pass the ARN of a secret in Secrets Manager. Give the table an [analysis rule](#analysis-rules) before you associate it. The role must let Clean Rooms read the data.

Deploy can change all parameters of a table, but only `Description`, `RoleArn` and `Tags` of an association.

**Deleting an association also deletes the stored data of the intermediate tables that use it**, including those of other members. If you delete only the table, its associations stay, but queries of them fail. Your source data stays in both cases.

## Analysis rules

This rule lets others count the customers of a table, but only in groups of at least 100:

```ts [infra/research.ts]
import { CleanRoomsConfiguredTableAnalysisRule } from "@notation/aws/resources/cleanrooms";

export const customers = new CleanRoomsConfiguredTableAnalysisRule(
  "research:customers",
  {
    config: {
      ConfiguredTableId: table.outputRef("ConfiguredTableId"),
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

## Analysis template

```ts [infra/research.ts]
import { CleanRoomsAnalysisTemplate } from "@notation/aws/resources/cleanrooms";

export const overlap = new CleanRoomsAnalysisTemplate("research:overlap", {
  config: {
    MembershipId: membership.outputRef("MembershipId"),
    AnalysisTemplateName: "overlap",
    Format: "PYSPARK_1_0",
    Source: {
      artifacts: {
        entryPoint: { location: { bucket: "shop-jobs", key: "overlap.py" } },
        roleArn: "arn:aws:iam::123456789012:role/clean-rooms-jobs",
      },
    },
  },
});
```

**Notation manages only PySpark templates.** AWS treats the text of an SQL template as sensitive, and deploy would write it to the state as plain text. Create SQL templates outside Notation.

Only `Description` and `Tags` can change. For a new version of the code, declare another template.

## Intermediate table

```ts [infra/research.ts]
import { CleanRoomsIntermediateTable } from "@notation/aws/resources/cleanrooms";

export const matches = new CleanRoomsIntermediateTable("research:matches", {
  config: {
    MembershipId: membership.outputRef("MembershipId"),
    IntermediateTableName: "matches",
    PopulationAnalysisConfiguration: {
      sqlParameters: {
        queryString: "SELECT customer_id, country FROM customers",
      },
    },
    RetentionInDays: 30,
  },
});
```

A new table is empty. Fill it with an analysis in AWS, and give it an [analysis rule](#analysis-rules) before you query it. Use an analysis in SQL, as above, or the ARN of an analysis template. The name must be unique in the collaboration. The state contains the text of the query, so don't put a secret in it.

Only `Description`, `KmsKeyArn` and `Tags` can change. A new key applies the next time that you fill the table. Deploy can't change the types of the columns. **Deleting the table deletes its stored data.**

## ID mapping

Members often use different IDs for the same customer. An ID mapping table matches them, with a workflow of AWS Entity Resolution. First associate the ID namespace of each side:

```ts [infra/research.ts]
import {
  CleanRoomsIdMappingTable,
  CleanRoomsIdNamespaceAssociation,
} from "@notation/aws/resources/cleanrooms";

export const namespace = new CleanRoomsIdNamespaceAssociation(
  "research:customer-ids",
  {
    config: {
      MembershipId: membership.outputRef("MembershipId"),
      IdNamespaceAssociationName: "customer-ids",
      InputReferenceConfig: {
        inputReferenceArn:
          "arn:aws:entityresolution:eu-west-1:123456789012:idnamespace/customers",
        manageResourcePolicies: true,
      },
    },
  },
);

export const mapping = new CleanRoomsIdMappingTable("research:id-mapping", {
  config: {
    MembershipId: membership.outputRef("MembershipId"),
    IdMappingTableName: "customer_mapping",
    InputReferenceConfig: {
      inputReferenceArn:
        "arn:aws:entityresolution:eu-west-1:123456789012:idmappingworkflow/customers",
      manageResourcePolicies: true,
    },
  },
});
```

With `manageResourcePolicies`, Clean Rooms changes the policy of the namespace or workflow, so that the collaboration can use it. Deploy creates the mapping table without data. Fill it in AWS.

Deploy can change `Description`, `KmsKeyArn` and `Tags` of a mapping table, and everything except `MembershipId` and `InputReferenceConfig` of a namespace association. **Deleting a mapping table also deletes the stored data of the intermediate tables that use it.**

## Audience model

```ts [infra/research.ts]
import { CleanRoomsConfiguredAudienceModelAssociation } from "@notation/aws/resources/cleanrooms";

export const audience = new CleanRoomsConfiguredAudienceModelAssociation(
  "research:audience",
  {
    config: {
      MembershipId: membership.outputRef("MembershipId"),
      ConfiguredAudienceModelAssociationName: "similar-customers",
      ConfiguredAudienceModelArn:
        "arn:aws:cleanrooms-ml:eu-west-1:123456789012:configured-audience-model/customers",
      ManageResourcePolicies: true,
    },
  },
);
```

Only the name, `Description` and `Tags` can change. With `ManageResourcePolicies`, Clean Rooms manages the policy of the model. Deploy then also needs permission to create, update and delete that policy.

## Limits

- **Deploy refuses to remove an optional parameter** such as `Description` once it is set, because AWS doesn't document how. Set another value instead.
- **Deploy doesn't notice a change of a fixed parameter** outside Notation.

## Permissions

Deploy needs the `Create`, `Get`, `Update` and `Delete` permissions of `cleanrooms` for each kind of resource, such as `CreateMembership`. For tags, it needs `ListTagsForResource`, `TagResource` and `UntagResource`. A resource that names a role also needs `iam:PassRole` for it. To change the columns or the source of a table, deploy also needs `UpdateConfiguredTableAllowedColumns` or `UpdateConfiguredTableReference`.
