# Amazon Keyspaces

Amazon Keyspaces is a database that works with Apache Cassandra drivers. A keyspace is a group of tables. A user-defined type groups several fields, such as the parts of an address, so that a table can store them in one column.

> **These resources are Untested.** They only follow AWS's documentation, and no test of Notation runs them against AWS. Try them on a stage without production data first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) one of them, even with `--override-loss-protection`. You can still destroy them.

| Class | Manages | Status |
| :--- | :--- | :--- |
| [`KeyspacesKeyspace`](#keyspace) | A keyspace, and the Regions that it is in | **Untested** |
| [`KeyspacesTable`](#table) | A table in a keyspace | **Untested** |
| [`KeyspacesUserDefinedType`](#user-defined-type) | A type in a keyspace | **Untested** |

Keyspaces is an [optional service](./overview.md#optional-services), so install its package first:

```sh [Terminal]
@pm.add("@notation/blueprints-aws-keyspaces")
```

Import the classes from the path of the service, `@notation/aws/resources/keyspaces`. Deploy fails if the keyspace, table or type already exists, and doesn't take it over. If a create is interrupted, the resource might exist without Notation knowing it. Delete it in Keyspaces before you deploy again.

## Keyspace

`KeyspacesKeyspace` is **Untested**, and deploy never replaces it:

```ts [infra/database.ts]
import { KeyspacesKeyspace } from "@notation/aws/resources/keyspaces";

export const shop = new KeyspacesKeyspace("keyspaces:shop", {
  config: { KeyspaceName: "shop" },
});
```

| Parameter | Description |
| :--- | :--- |
| `KeyspaceName` | Required, and can't change. 1 to 48 letters, digits and `_` |
| `ReplicationSpecification` | The Regions that have a copy of the keyspace. One Region by default |
| `Tags` | The tags as an object. Deploy removes a tag that isn't here |

The output is `ResourceArn`.

To copy the keyspace to more Regions, list all of them with the one that you deploy to:

```ts [infra/database.ts]
ReplicationSpecification: {
  replicationStrategy: "MULTI_REGION",
  regionList: ["eu-west-1", "us-east-1"],
},
```

Each table must have `ClientSideTimestamps` before you add a Region to its keyspace. Deploy adds one Region at a time and waits for each, which can take long. If deploy stops waiting, deploy again and it goes on.

**Deploy can't remove a Region.** It refuses a shorter `regionList`, also when someone else added the Region. Without `ReplicationSpecification`, deploy leaves the Regions alone.

**Deploy refuses to delete a keyspace that has tables.** Keyspaces would delete them with all their rows. Delete tables that your code doesn't have in Keyspaces first. A table that someone makes between this check and the delete is lost.

## Table

`KeyspacesTable` is **Untested**, and deploy never replaces it. This table has the orders of each customer, with the newest first:

```ts [infra/database.ts]
import { KeyspacesTable } from "@notation/aws/resources/keyspaces";

export const orders = new KeyspacesTable("keyspaces:orders", {
  config: {
    KeyspaceName: shop.outputRef("KeyspaceName"),
    TableName: "orders",
    SchemaDefinition: {
      allColumns: [
        { name: "customer_id", type: "uuid" },
        { name: "created_at", type: "timestamp" },
        { name: "total", type: "decimal" },
      ],
      partitionKeys: [{ name: "customer_id" }],
      clusteringKeys: [{ name: "created_at", orderBy: "DESC" }],
    },
    PointInTimeRecovery: { status: "ENABLED" }, // ← lets you restore the table
  },
});
```

`KeyspaceName`, `TableName` and `SchemaDefinition` are required. The outputs are `ResourceArn` and `LatestStreamArn`.

| Parameter | Description |
| :--- | :--- |
| `SchemaDefinition` | `allColumns` has every column. `partitionKeys`, `clusteringKeys` and `staticColumns` name some of them |
| `Comment` | A description. It can't change |
| `CapacitySpecification` | `{ throughputMode: "PAY_PER_REQUEST" }` by default, or `PROVISIONED` with `readCapacityUnits` and `writeCapacityUnits` |
| `AutoScalingSpecification` | Changes the provisioned capacity of reads and writes between a minimum and a maximum |
| `ReplicaSpecifications` | The provisioned read capacity in single Regions |
| `WarmThroughputSpecification` | The reads and writes per second that the table is ready for. |
| `EncryptionSpecification` | `{ type: "AWS_OWNED_KMS_KEY" }` by default, or `CUSTOMER_MANAGED_KMS_KEY` with the ARN of a KMS key |
| `PointInTimeRecovery` | `status` is `"ENABLED"` or `"DISABLED"`. It is off by default |
| `Ttl` | `{ status: "ENABLED" }` lets rows expire |
| `DefaultTimeToLive` | After how many seconds a new row expires. `0` keeps rows forever |
| `ClientSideTimestamps` | `{ status: "ENABLED" }`, which a keyspace in several Regions needs |
| `CdcSpecification` | A stream of the changes to the rows. `viewType` says what the stream has of each row |
| `Tags` | The tags as an object. Deploy removes a tag that isn't here |

Notation can't set the tags of a stream.

### Update a table

Keyspaces makes one change at a time, so deploy makes one after another and waits for each. If one fails, the changes before it stay. Deploy again and it goes on with the others.

Deploy can add a column. It refuses these changes, because they lose data or because Keyspaces can't make them:

- The removal of a column. Drop it with CQL first, then remove it from your code
- Another type for a column, or a change to the keys or the static columns
- Another `viewType` while the stream is on. Turn the stream off and deploy, then turn on a new one
- The removal of `PointInTimeRecovery`, `DefaultTimeToLive`, `EncryptionSpecification`, `CapacitySpecification`, `AutoScalingSpecification`, `ReplicaSpecifications` or `CdcSpecification`. Keyspaces would keep the setting, so set the value that you want instead

`Ttl` and `ClientSideTimestamps` can't be turned off. If you remove them or `WarmThroughputSpecification` from your code, the table keeps them.

Deploy leaves the settings and columns alone that your code doesn't have. It also accepts the capacity that auto scaling chose, and a warm throughput above yours. AWS doesn't document how to lower the warm throughput, so deploy only raises it.

**A table whose KMS key Keyspaces can't use is not accessible.** Deploy stops with an error, unless it changes `EncryptionSpecification`.

### Delete a table

**Deleting a table deletes its rows.** With `PointInTimeRecovery`, you can restore them for 35 days with another tool, unless another table has the name by then.

If someone deletes the table in AWS, **the next deploy creates an empty table with the same name, and Keyspaces can then no longer restore the old one**. Restore the table under another name before you deploy.

## User-defined type

`KeyspacesUserDefinedType` is **Untested**:

```ts [infra/database.ts]
import { KeyspacesUserDefinedType } from "@notation/aws/resources/keyspaces";

export const address = new KeyspacesUserDefinedType("keyspaces:address", {
  config: {
    KeyspaceName: shop.outputRef("KeyspaceName"),
    TypeName: "address",
    FieldDefinitions: [
      { name: "street", type: "text" },
      { name: "city", type: "text" },
      { name: "postcode", type: "text" },
    ],
  },
});
```

**Keyspaces can't change a type.** Declare a type with another resource ID and `TypeName`, and use it in new tables. Deploy only checks that the type still exists, and not whether its fields differ from your code.

`TypeName` starts with a lowercase letter and has up to 48 lowercase letters, digits and `_`. Deploy fails if the type already exists. A field can use another type of the same keyspace if it is frozen, such as `frozen<address>`.

Keyspaces refuses to delete a type that a table or another type uses.

## Permissions

Deploy needs these permissions of `cassandra`:

| Class | Permissions |
| :--- | :--- |
| `KeyspacesKeyspace` | `Create`, `Select`, `Alter`, `Modify`, `Drop`, `TagResource`, `UntagResource` |
| `KeyspacesTable` | The same without `Modify`, and `Select` for the system keyspace |
| `KeyspacesUserDefinedType` | `Create` and `Drop` for the keyspace, and `Select` for the keyspace and the system keyspace |

- **In several Regions**, it also needs `CreateMultiRegionResource`, `SelectMultiRegionResource`, `AlterMultiRegionResource`, `ModifyMultiRegionResource` and `DropMultiRegionResource`, and `iam:CreateServiceLinkedRole` to add a Region.
- **For provisioned capacity**, it also needs `DescribeScalableTargets` and `DescribeScalingPolicies` of `application-autoscaling` to read auto scaling. Turning it on needs the permissions that AWS lists for auto scaling.
- **For a KMS key of your own**, it also needs the permissions that AWS lists for that key.
