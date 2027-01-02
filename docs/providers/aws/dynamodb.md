# AWS DynamoDB

Amazon DynamoDB stores items in tables and finds each item by its key. Notation manages a table with its indexes and settings as one low-level resource, `dynamodb.Table`. It can also make a [backup](#backups) of a table. Separate resources manage a table's [policy](#resource-policy), its [Kinesis stream](#send-changes-to-kinesis), [Contributor Insights](#contributor-insights) and [legacy global tables](#legacy-global-tables). It doesn't read or write items.

For AWS credential and region setup, see [AWS Overview](./overview.md).

## Declare a table

Declare a table with `dynamodb.Table` from `@notation/aws/resources`, and let a Lambda function write to it. The function uses `@aws-sdk/client-dynamodb`, so install it if your project doesn't have it:

```sh [Terminal]
@pm.add("@aws-sdk/client-dynamodb")
```

::code-group

```ts [infra/orders.ts]
import { dynamodb } from "@notation/aws/resources";

export const ordersTable = new dynamodb.Table("table:orders", {
  config: {
    AttributeDefinitions: [{ AttributeName: "orderId", AttributeType: "S" }],
    KeySchema: [{ AttributeName: "orderId", KeyType: "HASH" }],
    BillingMode: "PAY_PER_REQUEST",
    DeletionProtectionEnabled: true,
    PointInTimeRecoverySpecification: { PointInTimeRecoveryEnabled: true },
  },
});
```

```ts [runtime/create-order.ts]
import { DynamoDBClient, PutItemCommand } from "@aws-sdk/client-dynamodb";
import { $lambda, type LambdaHandler } from "@notation/aws/lambda";
import { ordersTable } from "../infra/orders";

const client = new DynamoDBClient();

export const lambda = $lambda({
  id: "create-order",
  env: () => ({ ORDERS_TABLE: ordersTable.outputRef("TableName") }),
  policy: () => [
    {
      Effect: "Allow",
      Action: ["dynamodb:PutItem"],
      Resource: ordersTable.outputRef("TableArn"),
    },
  ],
});

export const handler: LambdaHandler<typeof lambda> = async () => {
  await client.send(
    new PutItemCommand({
      TableName: lambda.env().ORDERS_TABLE,
      Item: { orderId: { S: "ord_123" } },
    }),
  );
};
```

::

- `KeySchema` names the partition key (`HASH`), and optionally a sort key (`RANGE`).
- `AttributeDefinitions` gives the type of each attribute that a key of the table or of an index uses. DynamoDB doesn't need the types of other attributes, and deploy refuses them.
- `PAY_PER_REQUEST` is on-demand billing. `PROVISIONED` needs `ProvisionedThroughput` for the table and for each global index.

Deploy generates the table's name, such as `shop--dev--orders-1a2b3c4d` (see [Physical Names](../../core/physical-names.md)).

## Keep the items

**Deploy refuses every change that would replace the table**, because the new table starts empty. A change to `KeySchema`, `LocalSecondaryIndexes` or the type of a key attribute needs a new table. To keep the items, declare a second table with another ID, copy the items to it, and then remove the first.

If you don't need the items, replace the table with [`--replace` and `--override-loss-protection`](../../cli/deploy.md). To replace a table because its key type changed, change the code and pass both flags too.

Removing the table from your code or running [`notation destroy`](../../cli/destroy.md) deletes the table with its items. Notation asks you to approve the loss first.

If point-in-time recovery is on when the table is deleted, DynamoDB keeps a system backup for 35 days, at no extra cost. You can restore a new table from it.

`DeletionProtectionEnabled: true` makes DynamoDB refuse to delete the table. Notation never turns the protection off for you. To delete the table, set the parameter to `false`, deploy, and then remove the table.

## Settings that Notation manages

Notation manages an optional setting from the first deploy that sets it:

| Your code | What deploy does |
| :--- | :--- |
| Has never set the parameter | Leaves the setting alone and doesn't report drift, so another team can manage it |
| Sets the parameter | Applies the value, and sets it back if someone changes it outside Notation |
| Set the parameter before, and no longer does | Sets it back to DynamoDB's default once, and then leaves it alone |

**Point-in-time recovery is an exception.** Turning it off loses the history that you can restore from, so deploy refuses to remove the parameter while recovery is on. Set `{ PointInTimeRecoveryEnabled: false }` to turn it off.

If you leave out `RecoveryPeriodInDays`, a deploy that sets or changes this parameter uses 35 days. Notation then doesn't report a period that someone changes outside Notation as drift.

DynamoDB takes one kind of change at a time. Deploy sends the changes one after another, and waits for each. If deploy stops partway, the next deploy reads the table and continues.

## Expire items

`TimeToLiveSpecification` names an attribute that holds a time in epoch seconds. DynamoDB deletes each item some time after that time:

```ts [infra/orders.ts]
TimeToLiveSpecification: { Enabled: true, AttributeName: "expiresAt" },
```

**DynamoDB allows one change of this setting an hour.** If you change it sooner, deploy fails and asks you to deploy again later. Another attribute needs two changes, so deploy refuses it as one. Deploy `{ Enabled: false }` first, and the new attribute an hour later.

## Indexes

An index lets you query the table by other keys. `GlobalSecondaryIndexes` can change at any time. This index finds the orders of a customer:

```ts [infra/orders.ts]
AttributeDefinitions: [
  { AttributeName: "orderId", AttributeType: "S" },
  { AttributeName: "customerId", AttributeType: "S" }, // [!code highlight]
],
GlobalSecondaryIndexes: [
  {
    IndexName: "by-customer",
    KeySchema: [{ AttributeName: "customerId", KeyType: "HASH" }],
    Projection: { ProjectionType: "ALL" },
  },
],
```

- **A new index takes minutes**, even on an empty table, and longer on a large one. Deploy makes one index at a time and waits up to about 30 minutes for all changes to the table. If deploy gives up, DynamoDB keeps building, and the next deploy continues.
- **A change to the keys or projection of an index rebuilds it.** Deploy deletes the index before it makes the new one, so queries fail in between. To avoid that, deploy a second index with another name, move your queries to it, and then remove the first index.
- **An index that is missing from the list is deleted**, once Notation manages the list. When you first set `GlobalSecondaryIndexes`, deploy fails if the table has an index that isn't in it. Add that index to your code, or delete it yourself.
- **An index can stay behind if you give up on the first deploy that sets the list.** If that deploy stops after it made an index and you then remove `GlobalSecondaryIndexes` from your code, deploy leaves the index in place, because it can't confirm who made it. Delete the index yourself.

`LocalSecondaryIndexes` share the table's partition key and can only be set when the table is created.

## Capacity

With `PROVISIONED` billing, deploy sends the `ProvisionedThroughput` of the table or of an index only when you change it in your code. A switch from `PAY_PER_REQUEST` sends all of them. Notation doesn't compare capacity with the live table, because auto scaling changes it. A capacity that you change in your code overrides the one that auto scaling set.

If a deploy that changes the capacity of an index stops partway, deploy the same code again to finish it. If you go back to the old capacity in your code instead, check the index in DynamoDB, because deploy doesn't set its capacity back.

## Streams

`StreamSpecification` turns on a stream of the changes to items. The output `LatestStreamArn` is the ARN of the newest stream. The view type of a stream can't change, so deploy turns the stream off and starts another with a new ARN. Records that consumers haven't read stay in the old stream for up to 24 hours.

## Encryption

DynamoDB always encrypts tables. `SSESpecification` chooses the key:

| Value | Key |
| :--- | :--- |
| `{ Enabled: false }`, or never set | A key that AWS owns |
| `{ Enabled: true }` | The AWS managed key `aws/dynamodb` in your account |
| `{ Enabled: true, KMSMasterKeyId }` | Your KMS key. Give its key ARN, because DynamoDB returns the ARN and not the alias |

**Keep the old key enabled until the deploy that changes it has finished.** If the table's key is disabled or deleted, the table can't be used.

Without `KMSMasterKeyId`, Notation can't tell which KMS key the table uses. It then doesn't report a change to another KMS key as drift.

When you change your code to `{ Enabled: true }`, the table can have a KMS key that Notation doesn't know. An update that stopped may have set it, or someone outside Notation. Deploy then switches the table to the key that AWS owns first, and then to the AWS managed key. If deploy stops in between, the next deploy continues.

**DynamoDB allows four changes of the key in 24 hours**, and the switch through the key that AWS owns uses two of them. If deploy reaches the limit, deploy again later.

## Backups

> `DynamoDBBackup` is **Untested**. Notation hasn't run it against AWS. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) a backup, even with `--override-loss-protection`.

`dynamodb.DynamoDBBackup` makes one full backup of a table when it is first deployed:

```ts [infra/orders-backup.ts]
import { dynamodb } from "@notation/aws/resources";
import { ordersTable } from "./orders";

export const beforeMigration = new dynamodb.DynamoDBBackup("before-migration", {
  config: {
    BackupName: "orders-before-migration",
    TableName: ordersTable.outputRef("TableName"),
  },
});
```

**Deploy deletes the backup and the data in it when you remove the resource from your code, or destroy the stage.** Make a backup that must outlive the stage outside Notation.

A backup never changes, so deploy refuses a change of its name or table. For a newer backup, declare another one with another ID. If someone deletes the backup outside Notation, the next deploy makes a new one with the table's data at that time. To restore a backup, use the AWS console or CLI, which restore it into a new table.

AWS charges for a backup for as long as it exists. The backup leaves out the tags of the table. If the table uses a KMS key of your own, keep that key for as long as the backup.

If a deploy stops while it makes a backup, look for an extra backup in DynamoDB before you deploy again. Backup names aren't unique, so the next deploy can make a second one.

## Resource policy

> `DynamoDBResourcePolicy` is **Untested**. It only follows AWS's documentation, and Notation hasn't run it against AWS. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) it, even with `--override-loss-protection`.

A resource policy says who else can use a table and its indexes, such as another AWS account:

```ts [infra/orders.ts]
new dynamodb.DynamoDBResourcePolicy("orders-policy", {
  config: {
    ResourceArn: ordersTable.outputRef("TableArn"),
    Policy: {
      Version: "2012-10-17",
      Statement: [
        {
          Effect: "Allow",
          Principal: { AWS: "123456789012" },
          Action: ["dynamodb:GetItem", "dynamodb:Query"],
          Resource: ordersTable.outputRef("TableArn"),
        },
      ],
    },
  },
});
```

- A table has one policy, so put all statements in one resource. A stream has its own policy. To manage it, use the ARN of the stream as `ResourceArn`.
- **Deploy never overwrites a policy that it didn't write.** It tells DynamoDB to refuse the first write if there is a policy. If a deploy stops during that write, the next one refuses the policy too. Delete it only if that deploy wrote it.
- If someone changes the policy outside Notation, the next deploy writes yours again.
- DynamoDB refuses a policy that gives public access. It can also refuse one that would stop you from changing the policy later. Notation doesn't use the option that forces such a policy.
- DynamoDB blocks the next change of a policy for 15 seconds, and a new policy takes some time to apply. Deploy waits if DynamoDB asks it to, but it doesn't check that the policy applies.
- Removing the policy takes away the access that it gave.
- If you delete a role that the policy names, the next deploy tries to write the policy again, and DynamoDB refuses it. Remove the role from the policy too.

## Send changes to Kinesis

> `DynamoDBKinesisStreamingDestination` is **Untested**. It only follows AWS's documentation, and Notation hasn't run it against AWS. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) it, even with `--override-loss-protection`.

This resource sends each change to the items of a table to a Kinesis data stream in the same account and region:

```ts [infra/orders.ts]
new dynamodb.DynamoDBKinesisStreamingDestination("orders-changes", {
  config: {
    TableName: ordersTable.outputRef("TableName"),
    StreamArn: "arn:aws:kinesis:eu-west-1:123456789012:stream/orders",
  },
});
```

- **A table sends its changes to one stream at a time.** Deploy refuses a table that already has an active stream, and refuses to change `StreamArn` or `TableName`. To move to another stream, remove the resource and deploy, and then declare it with the new stream.
- **The stream misses the changes that are made while the resource is off.** DynamoDB doesn't send them later.
- `ApproximateCreationDateTimePrecision` is `"MILLISECOND"` or `"MICROSECOND"`, and defaults to `"MILLISECOND"`. DynamoDB allows three changes of it in 24 hours.
- If DynamoDB can't use the stream, deploy fails with its reason. DynamoDB reports a stream that doesn't exist as a missing permission. Fix the cause and deploy again.
- If someone disables the destination outside Notation, the next deploy enables it again.
- Records can arrive more than once and in another order. DynamoDB skips a record that is larger than the stream allows.
- AWS charges for the change records and for the stream.

## Contributor Insights

> `DynamoDBContributorInsights` is **Untested**. It only follows AWS's documentation, and Notation hasn't run it against AWS. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) it, even with `--override-loss-protection`.

Contributor Insights shows which keys of a table are used and throttled most:

```ts [infra/orders.ts]
new dynamodb.DynamoDBContributorInsights("orders-insights", {
  config: {
    TableName: ordersTable.outputRef("TableName"),
    ContributorInsightsMode: "THROTTLED_KEYS",
  },
});
```

**The graphs show the values of your keys as plain text** to everyone who can read CloudWatch in the account. Don't turn it on if a key holds private data, such as an email address.

- `IndexName` turns it on for a global secondary index instead. The table and each index need their own resource. Both names are fixed.
- `ContributorInsightsMode` is `"ACCESSED_AND_THROTTLED_KEYS"`, the default, or `"THROTTLED_KEYS"`.
- AWS charges for each CloudWatch rule that DynamoDB makes, and for its events. A table can have up to four rules.
- Deploy refuses a table or index for which it is already on. If a deploy stops while it turns it on, turn it off in DynamoDB and deploy again.
- **Removing the resource deletes the CloudWatch rules.** Deploy and [`notation destroy`](../../cli/destroy.md) ask you to approve that first, because AWS doesn't say whether you can still see their history.

## Legacy global tables

> `DynamoDBGlobalTable` is **Untested**. It only follows AWS's documentation, and Notation hasn't run it against AWS. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) it, even with `--override-loss-protection`.

`dynamodb.DynamoDBGlobalTable` makes tables with the same name in several regions copy their changes to each other. It uses version 2017.11.29, which AWS calls legacy. **AWS recommends version 2019.11.21 instead, and refuses the legacy version in some accounts.** Notation has no resource for the newer version. Use this one only if you already depend on the legacy version.

```ts [infra/orders.ts]
new dynamodb.DynamoDBGlobalTable("orders-global", {
  config: {
    GlobalTableName: ordersTable.outputRef("TableName"),
    ReplicationGroup: [{ RegionName: "eu-west-1" }, { RegionName: "us-east-1" }],
  },
});
```

Each region in `ReplicationGroup` must already have a table with this name, the same keys and indexes, no items, and a stream with `NEW_AND_OLD_IMAGES`. Notation generates the name of a table and makes it in one region. So deploy the table first, make the tables in the other regions with the same name yourself, and then add the global table to your code.

**Notation never removes a replica.** AWS's documentation disagrees on whether a table keeps its items when it stops being a replica. So deploy lets you add a region, but fails if you drop a region that still has a replica. Plan doesn't check this, and shows the change as an update. To drop a region:

1. Back up the items that you need from the table in that region.
2. Remove the replica yourself, with `UpdateGlobalTable` in the AWS CLI or an SDK.
3. Remove the region from `ReplicationGroup` and deploy. Deploy changes nothing in AWS, and Notation stops managing the region.

Don't deploy between steps 2 and 3. While the region is in your code, deploy tries to add its replica again. That fails if the table is missing or still has items, and otherwise replication starts again.

For the same reason, **Notation can't delete a global table that has replicas**:

- If you remove the resource from your code or run [`notation destroy`](../../cli/destroy.md), the command fails and the global table stays. With the output ref in the example, the table stays too.
- To go on, back up the items that you need, remove the replicas yourself, and run the command again.

Deploy refuses a global table that already exists. It doesn't report a region that someone else adds. It also doesn't manage the capacity and auto scaling of the replicas, which must be the same in every region. If you change `ProvisionedThroughput` or `BillingMode` of a replica's table, make the same change in the other regions.

## Tables that already exist

Deploy fails if a table with the generated name exists, and never takes that table over.

If a deploy stops while it creates a table, or can't finish the settings of a new table, Notation can't confirm later that it made the table. The next deploy or destroy stops if a table with the name exists. Check the table and its items in DynamoDB, and delete it only if that deploy created it. Then run the command again (see [Recovery](../../core/recovery.md#unfinished-creates)).

## AWS permissions

The identity that deploys needs these actions on `arn:aws:dynamodb:<region>:<account>:table/<app>--*`:

- `dynamodb:CreateTable`, `dynamodb:DescribeTable`, `dynamodb:UpdateTable` and `dynamodb:DeleteTable`
- `dynamodb:DescribeTimeToLive` and `dynamodb:UpdateTimeToLive` for `TimeToLiveSpecification`
- `dynamodb:DescribeContinuousBackups` and `dynamodb:UpdateContinuousBackups` for `PointInTimeRecoverySpecification`
- `dynamodb:ListTagsOfResource`, `dynamodb:TagResource` and `dynamodb:UntagResource` for `Tags`

For a backup, it also needs `dynamodb:CreateBackup` on the table, and `dynamodb:DescribeBackup` and `dynamodb:DeleteBackup` on `<table ARN>/backup/*`.

The other resources need these actions on the table:

| Used for | Actions |
| :--- | :--- |
| `DynamoDBResourcePolicy` | `dynamodb:GetResourcePolicy`, `dynamodb:PutResourcePolicy` and `dynamodb:DeleteResourcePolicy`, on the stream if the policy is for a stream |
| `DynamoDBKinesisStreamingDestination` | `dynamodb:DescribeKinesisStreamingDestination`, `dynamodb:EnableKinesisStreamingDestination`, `dynamodb:UpdateKinesisStreamingDestination` and `dynamodb:DisableKinesisStreamingDestination`, and `kinesis:PutRecords` and `kinesis:DescribeStream` on the stream |
| `DynamoDBContributorInsights` | `dynamodb:DescribeContributorInsights` and `dynamodb:UpdateContributorInsights`, and `kms:Decrypt` if the table uses a KMS key |
| `DynamoDBGlobalTable` | `dynamodb:CreateGlobalTable`, `dynamodb:DescribeGlobalTable` and `dynamodb:UpdateGlobalTable`, also on the global table and on the table in each region |

The first Kinesis destination and the first use of Contributor Insights in an account also need `iam:CreateServiceLinkedRole`, because DynamoDB creates a role for each.

A KMS key of your own needs permissions too, which [the DynamoDB guide](https://docs.aws.amazon.com/amazondynamodb/latest/developerguide/encryption.usagenotes.html) lists.

## Reference

`dynamodb.Table` (`aws/dynamodb/Table`) accepts these config parameters:

| Parameter | Description |
| :--- | :--- |
| `KeySchema` | Required. The partition key, and optionally a sort key. Can't change |
| `AttributeDefinitions` | Required. The type of each key attribute: `"S"`, `"N"` or `"B"` |
| `BillingMode` | Required. `"PAY_PER_REQUEST"` or `"PROVISIONED"` |
| `ProvisionedThroughput` | `ReadCapacityUnits` and `WriteCapacityUnits`. Required with `"PROVISIONED"`, and refused otherwise |
| `LocalSecondaryIndexes` | Up to 5 indexes. Can't change |
| `GlobalSecondaryIndexes` | Indexes with `IndexName`, `KeySchema`, `Projection`, and `ProvisionedThroughput` with `"PROVISIONED"` |
| `StreamSpecification` | `{ StreamEnabled: true, StreamViewType }` or `{ StreamEnabled: false }` |
| `SSESpecification` | `{ Enabled: true, KMSMasterKeyId }` or `{ Enabled: false }` |
| `TableClass` | `"STANDARD"` or `"STANDARD_INFREQUENT_ACCESS"`. DynamoDB allows two changes in 30 days |
| `DeletionProtectionEnabled` | Whether DynamoDB refuses to delete the table |
| `TimeToLiveSpecification` | `{ Enabled: true, AttributeName }` or `{ Enabled: false }` |
| `PointInTimeRecoverySpecification` | `{ PointInTimeRecoveryEnabled: true, RecoveryPeriodInDays }` or `{ PointInTimeRecoveryEnabled: false }`. The period is 1 to 35 days, and DynamoDB's default is 35 |
| `Tags` | Up to 50 tags as an object. A key can't start with `aws:` |

The outputs are `TableName`, `TableArn` and `LatestStreamArn`.

`dynamodb.Table` doesn't manage or compare the resource policy, Kinesis destinations, replicas, auto scaling, vector indexes, on-demand maximums, warm throughput or Contributor Insights. Deploy leaves them as they are, but a replaced table starts without them.

`dynamodb.DynamoDBBackup` (`aws/dynamodb/DynamoDBBackup`) accepts these config parameters:

| Parameter | Description |
| :--- | :--- |
| `BackupName` | Required. 3 to 255 letters, digits and `_.-`. Can't change |
| `TableName` | Required. The name of the table. Can't change |

The output is `BackupArn`.
