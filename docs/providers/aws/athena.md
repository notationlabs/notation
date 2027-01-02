# Amazon Athena

Amazon Athena runs SQL queries on data in Amazon S3. These resources set what each group of users can do, save queries under a name, reserve capacity, and turn on the system tables about your usage.

> **These resources are Untested.** They only follow AWS's documentation. Try them on a test account first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) one of them, even with `--override-loss-protection`. You can still destroy them.

| Class                                                           | Manages                                | Status       |
| :-------------------------------------------------------------- | :------------------------------------- | :----------- |
| [`AthenaPreparedStatement`](#prepared-statement)                | A query with parameters                | **Untested** |
| [`AthenaSystemTableConfiguration`](#system-table-configuration) | Whether Athena publishes system tables | **Untested** |
| [`AthenaNamedQuery`](#named-query) | A query that people can open and run | **Untested** |
| [`AthenaWorkGroup`](#workgroup) | The settings of a group of users | **Untested** |
| [`AthenaCapacityReservation`](#capacity-reservation) | Query capacity that only your queries use | **Untested** |
| [`AthenaDataCatalog`](#data-catalog) | A source of tables outside the Glue Data Catalog of your account | **Untested** |

Athena is an [optional service](./overview.md#optional-services), so install its package first:

```sh [Terminal]
@pm.add("@notation/blueprints-aws-athena")
```

Notation doesn't manage notebooks. Create them outside Notation. Import the classes from the path of the service, `@notation/aws/resources/athena`.

## Prepared statement

A prepared statement is a query that you run with different values for its `?` parameters:

```ts [infra/analytics.ts]
import { AthenaPreparedStatement } from "@notation/aws/resources/athena";

export const ordersByDay = new AthenaPreparedStatement("orders-by-day", {
  config: {
    WorkGroup: "primary",
    StatementName: "orders_by_day",
    QueryStatement: "SELECT * FROM shop.orders WHERE day = ?",
    Description: "The orders of one day",
  },
});
```

Deploy fails if the workgroup already has a statement with this name. It refuses a change of `WorkGroup` or `StatementName`.

| Parameter        | Description                                                                |
| :--------------- | :------------------------------------------------------------------------- |
| `WorkGroup`      | Required. The name of a workgroup                                          |
| `StatementName`  | Required. Starts with a letter or `_`, then letters, digits, `_`, `@`, `:` |
| `QueryStatement` | Required. The SQL                                                          |
| `Description`    | Required, because AWS doesn't document how to clear it                     |

Deploy needs the permissions `CreatePreparedStatement`, `GetPreparedStatement`, `UpdatePreparedStatement` and `DeletePreparedStatement` of `athena`.

## Named query

A named query appears in the Athena console, where people can open and run it:

```ts [infra/queries.ts]
import { AthenaNamedQuery } from "@notation/aws/resources/athena";

export const ordersPerDay = new AthenaNamedQuery("orders-per-day", {
  config: {
    Name: "Orders per day",
    Description: "The number of orders on each day",
    Database: "shop",
    WorkGroup: "analytics",
    QueryString: "SELECT day, count(*) FROM orders GROUP BY day",
  },
});
```

`Database` and `WorkGroup` can't change. You can change `Description`, but not remove it. Without `WorkGroup`, Athena saves the query in the workgroup `primary`. Names don't have to be unique, because Athena finds a query by the output `NamedQueryId`.

**If someone deletes the query in Athena, the next deploy fails.** AWS doesn't document which error it then returns, so Notation can't tell a missing query from another problem.

Deploy needs the permissions `CreateNamedQuery`, `GetNamedQuery`, `UpdateNamedQuery` and `DeleteNamedQuery` of `athena`.

## Workgroup

Each query runs in a workgroup, which says where the results go and how much a query can scan. This one is for the analysts of a shop:

```ts [infra/analytics.ts]
import { AthenaWorkGroup } from "@notation/aws/resources/athena";

export const analysts = new AthenaWorkGroup("analysts", {
  config: {
    Name: "analysts",
    Description: "Queries about the shop's orders",
    BytesScannedCutoffPerQuery: 100_000_000_000, // <- Athena stops a larger query
    ResultConfiguration: {
      OutputLocation: "s3://shop-query-results/analysts/",
      EncryptionConfiguration: { EncryptionOption: "SSE_S3" },
    },
  },
});
```

Deploy fails if the account and region already have a workgroup with this name. `Name` and `IdentityCenterConfiguration` can't change.

**Athena refuses to delete a workgroup that has saved queries, a query history or notebooks.** To delete them too, set `RecursiveDeleteOption` to `true` and deploy. Then remove the workgroup from your code. Deploy asks you to approve the loss. The results in S3 stay.

| Parameter | Description |
| :--- | :--- |
| `Name` | Required. 1 to 128 letters, digits and `._-` |
| `Description` | Up to 1,024 characters |
| `State` | `"ENABLED"`, or `"DISABLED"` to stop new queries. If you remove it, deploy enables the workgroup |
| `ResultConfiguration` | `OutputLocation`, `EncryptionConfiguration`, `ExpectedBucketOwner` and `AclConfiguration` for the results in S3 |
| `ManagedQueryResultsConfiguration` | `Enabled: true` keeps the results in Athena instead of your bucket |
| `EnforceWorkGroupConfiguration` | Whether these settings override those of a client. Athena's default is `true` |
| `EnableMinimumEncryptionConfiguration` | Whether results are always encrypted at least with `SSE_S3` |
| `PublishCloudWatchMetricsEnabled` | Whether Athena sends metrics to CloudWatch |
| `BytesScannedCutoffPerQuery` | At least 10,000,000 |
| `RequesterPaysEnabled` | Whether queries can read buckets for which the requester pays |
| `EngineVersion` | `SelectedEngineVersion`, which is `"AUTO"` or a version such as `"Athena engine version 3"` |
| `EngineConfiguration` | `MaxConcurrentDpus` and other sizes for Spark. For SQL, `Classifications` can limit the data processing units (DPUs) of a query |
| `ExecutionRole`, `MonitoringConfiguration`, `CustomerContentEncryptionConfiguration` | The role, the logs and the encryption key of Spark |
| `QueryResultsS3AccessGrantsConfiguration`, `IdentityCenterConfiguration` | Sign-ins with IAM Identity Center |
| `RecursiveDeleteOption` | Whether a delete also deletes the queries and notebooks |
| `Tags` | Tags as an object |

Deploy leaves a setting alone if your code never set it. If you remove a setting, deploy removes it in Athena too, with these exceptions. Deploy refuses to remove all or a part of `ExecutionRole`, `MonitoringConfiguration` and `QueryResultsS3AccessGrantsConfiguration`, or the sizes in `EngineConfiguration`. AWS's documentation doesn't say that Athena then clears them. Set another value instead, such as `Enabled: false`.

Deploy can't see a change to `IdentityCenterConfiguration` that was made outside Notation.

**Notation leaves out free-form engine settings**, because a Spark property can hold a secret, and state would store it as plain text. You can't set `AdditionalConfigs`, `SparkProperties` or `AdditionalConfiguration`. `Classifications` accepts only `athena-query-engine-properties`, with `min-dpu-count` and `max-dpu-count`. If someone sets another one in Athena, deploy keeps it.

Deploy needs the permissions `CreateWorkGroup`, `GetWorkGroup`, `UpdateWorkGroup`, `DeleteWorkGroup`, `ListTagsForResource`, `TagResource` and `UntagResource` of `athena`, and `iam:PassRole` for an execution role.

## Capacity reservation

A capacity reservation holds data processing units (DPUs), which run only the queries of the workgroups that you assign to it. **AWS charges for the DPUs while the reservation exists**, also when no query runs:

```ts [infra/analytics.ts]
import { AthenaCapacityReservation } from "@notation/aws/resources/athena";

export const capacity = new AthenaCapacityReservation("capacity", {
  config: { Name: "shop-analytics", TargetDpus: 24 },
});
```

Notation doesn't assign workgroups to a reservation. Assign them in the Athena console.

| Parameter | Description |
| :--- | :--- |
| `Name` | Required. Can't change |
| `TargetDpus` | Required. A multiple of 4. AWS decides the smallest number for your region |
| `Tags` | Tags as an object |

Deploy waits until the capacity is there, and fails if Athena can't allocate it. After a failed resize, choose another `TargetDpus` or deploy again later. If Athena couldn't allocate a new reservation, each later deploy fails, also with another `TargetDpus`. Destroy the reservation, and deploy again.

Deploy fails if the account and region already have a reservation with this name. Destroying the reservation cancels it, waits and then deletes it, so that the name is free again. Its workgroups then share capacity with other customers again. Deploy asks for approval first.

**Athena can't bring back a cancelled reservation.** If someone cancels it outside Notation, deploy stops with an error. Delete it in Athena, and deploy again to create a new one.

Deploy needs the permissions `CreateCapacityReservation`, `GetCapacityReservation`, `UpdateCapacityReservation`, `CancelCapacityReservation`, `DeleteCapacityReservation`, `ListTagsForResource`, `TagResource` and `UntagResource` of `athena`.

## Data catalog

A data catalog gives queries the tables of another source. A query then names the catalog, as in `SELECT * FROM "shop-dynamodb".default.orders`. This one uses a connector, which is a Lambda function that reads the source:

```ts [infra/analytics.ts]
import { AthenaDataCatalog } from "@notation/aws/resources/athena";

export const dynamodb = new AthenaDataCatalog("shop-dynamodb", {
  config: {
    Name: "shop-dynamodb",
    Type: "LAMBDA",
    Description: "The DynamoDB tables of the shop",
    Parameters: {
      function:
        "arn:aws:lambda:eu-west-1:123456789012:function:athena-dynamodb",
    },
  },
});
```

`Type` decides which `Parameters` you need:

| `Type` | Source | `Parameters` |
| :--- | :--- | :--- |
| `"LAMBDA"` | A connector | `function`, or both `metadata-function` and `record-function` |
| `"HIVE"` | A Hive metastore | `metadata-function`, and optionally `sdk-version` |
| `"GLUE"` | The Glue Data Catalog of an account | `catalog-id`, the ID of the account |

`Description` and `Tags` are optional. `Name` and `Type` can't change, and `Name` has only lowercase letters, digits and `_@-`, because Athena ignores the letter case.

Deploy fails if the account and region already have a catalog with this name. A delete only removes the catalog from Athena. The data and the Lambda function stay. If someone replaced the catalog with one of another type, deploy and destroy stop with an error.

**Notation leaves out the type `FEDERATED`**, because its parameters can hold the password of the source, and state would store it as plain text. For the same reason, `Parameters` refuses names that aren't in the table.

Athena has no error code of its own for a missing catalog, so Notation recognizes the message that ends with "was not found". If AWS changes the message, deploy fails after someone deletes the catalog outside Notation.

Deploy needs the permissions `CreateDataCatalog`, `GetDataCatalog`, `UpdateDataCatalog`, `DeleteDataCatalog`, `ListTagsForResource`, `TagResource` and `UntagResource` of `athena`.

## System table configuration

There is one system table configuration for each account and region. While it exists, Athena publishes usage data of all workgroups to tables in an S3 table bucket:

```ts [infra/analytics.ts]
import { AthenaSystemTableConfiguration } from "@notation/aws/resources/athena";

export const usage = new AthenaSystemTableConfiguration("usage", {
  config: { TableName: "ALL" },
});
```

**Declare it in one stage only.** Deploy fails if system tables are already on. Deleting the resource stops new data, and keeps the tables and the data that they have.

| Parameter   | Description                                                                    |
| :---------- | :----------------------------------------------------------------------------- |
| `TableName` | Required. Always `"ALL"`                                                       |
| `KmsKeyArn` | The ARN of your KMS key or alias. Without it, Athena uses keys that S3 manages |

A new key doesn't encrypt an existing table again. It takes effect only after the table is deleted. When you remove `KmsKeyArn`, deploy sends an empty value. AWS doesn't document whether Athena then removes the key or refuses the update. Notation doesn't manage the tags of the configuration.

Deploy needs the permissions `CreateSystemTableConfiguration`, `GetSystemTableConfiguration`, `UpdateSystemTableConfiguration` and `DeleteSystemTableConfiguration` of `athena`, `CreateTableBucket` and `PutTableBucketPolicy` of `s3tables`, and `kms:DescribeKey` for your key.
