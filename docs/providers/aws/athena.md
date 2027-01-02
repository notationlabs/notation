# Amazon Athena

Amazon Athena runs SQL queries on data in Amazon S3. These resources save a query under a name, and turn on the system tables about your usage.

> **These resources are Untested.** They only follow AWS's documentation. Try them on a test account first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) one of them, even with `--override-loss-protection`. You can still destroy them.

| Class                                                           | Manages                                | Status       |
| :-------------------------------------------------------------- | :------------------------------------- | :----------- |
| [`AthenaPreparedStatement`](#prepared-statement)                | A query with parameters                | **Untested** |
| [`AthenaSystemTableConfiguration`](#system-table-configuration) | Whether Athena publishes system tables | **Untested** |
| [`AthenaNamedQuery`](#named-query) | A query that people can open and run | **Untested** |

Athena is an [optional service](./overview.md#optional-services), so install its package first:

```sh [Terminal]
@pm.add("@notation/blueprints-aws-athena")
```

Notation doesn't manage workgroups or notebooks. Create them outside Notation. Import the classes from the path of the service, `@notation/aws/resources/athena`.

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
