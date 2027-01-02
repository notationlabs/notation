# AWS Database Migration Service

AWS Database Migration Service (DMS) copies data between databases. These resources manage homogeneous migrations, in which the source and the target have the same kind of database, and notifications about DMS. They can also test the connection of a replication instance to a database.

> **These resources are Untested.** They only follow AWS's documentation. Try them on a stage without production data first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) one of them, even with `--override-loss-protection`. You can still destroy them.

| Class | Manages | Status |
| :--- | :--- | :--- |
| [`DatabaseMigrationServiceReplicationSubnetGroup`](#replication-subnet-group) | The subnets that DMS can run in | **Untested** |
| [`DatabaseMigrationServiceInstanceProfile`](#instance-profile) | The network and encryption settings of migration projects | **Untested** |
| [`DatabaseMigrationServiceMigrationProject`](#migration-project) | A source database, a target database and an instance profile | **Untested** |
| [`DatabaseMigrationServiceDataMigration`](#data-migration) | The tables to copy, and how to copy them | **Untested** |
| [`DatabaseMigrationServiceEventSubscription`](#event-subscription) | An SNS topic that gets messages about DMS | **Untested** |
| [`DatabaseMigrationServiceConnection`](#connection) | A tested connection to a database | **Untested** |

DMS is an [optional service](./overview.md#optional-services), so install its package first:

```sh [Terminal]
@pm.add("@notation/blueprints-aws-database-migration-service")
```

Notation doesn't manage certificates, data providers, endpoints, replication instances or serverless replications. Create them outside Notation and use their ARNs in your code.

## What the resources have in common

Import the classes from the path of the service, `@notation/aws/resources/database-migration-service`.

- **Most settings are required.** AWS doesn't document whether an update that leaves out a setting also clears it.
- **`Tags` is an object**, such as `{ team: "data" }`. Deploy removes a tag that isn't in your code. Replication subnet groups and event subscriptions have no `Tags`, and deploy doesn't change the tags that you set on them yourself.
- **Roles, keys and other resources are set by ARN or ID.** Deploy doesn't check that DMS can use them.

## Replication subnet group

A replication subnet group needs at least two subnets of one VPC, in two Availability Zones:

```ts [infra/dms.ts]
import { deployment } from "@notation/core";
import { DatabaseMigrationServiceReplicationSubnetGroup } from "@notation/aws/resources/database-migration-service";

const { app, stage } = deployment();

export const subnets = new DatabaseMigrationServiceReplicationSubnetGroup(
  "dms:subnets",
  {
    config: {
      ReplicationSubnetGroupIdentifier: `${app}--${stage}--dms`,
      ReplicationSubnetGroupDescription: "Private subnets for DMS",
      SubnetIds: ["subnet-0a1b2c3d4e5f60001", "subnet-0a1b2c3d4e5f60002"],
    },
  },
);
```

The identifier has lowercase letters, digits, `.`, `_` and `-`, and can't change. Deploy updates the subnets when your code changes, but it doesn't notice if someone changes them in AWS.

## Instance profile

An instance profile says where the migrations of a project run:

```ts [infra/dms.ts]
import { DatabaseMigrationServiceInstanceProfile } from "@notation/aws/resources/database-migration-service";

export const profile = new DatabaseMigrationServiceInstanceProfile(
  "dms:profile",
  {
    config: {
      InstanceProfileName: `${app}--${stage}--dms`,
      Description: "Runs in the private subnets",
      AvailabilityZone: "eu-west-1a",
      KmsKeyArn:
        "arn:aws:kms:eu-west-1:123456789012:key/1a2b3c4d-5e6f-7a8b-9c0d-1e2f3a4b5c6d",
      NetworkType: "IPV4",
      PubliclyAccessible: false,
      SubnetGroupIdentifier: `${app}--${stage}--dms`,
      VpcSecurityGroups: ["sg-0a1b2c3d4e5f60001"],
    },
  },
);
```

DMS refuses to delete an instance profile that a migration project uses.

## Migration project

A migration project connects two data providers, which store the addresses of the databases. The passwords stay in Secrets Manager:

```ts [infra/dms.ts]
import { DatabaseMigrationServiceMigrationProject } from "@notation/aws/resources/database-migration-service";

export const project = new DatabaseMigrationServiceMigrationProject(
  "dms:project",
  {
    config: {
      MigrationProjectName: `${app}--${stage}--orders`,
      Description: "Moves the orders to Aurora",
      InstanceProfileIdentifier: profile.outputRef("InstanceProfileArn"),
      SourceDataProviderDescriptors: [
        {
          DataProviderIdentifier:
            "arn:aws:dms:eu-west-1:123456789012:data-provider:OLDORDERS",
          SecretsManagerSecretId:
            "arn:aws:secretsmanager:eu-west-1:123456789012:secret:old-orders-AbCdEf",
          SecretsManagerAccessRoleArn:
            "arn:aws:iam::123456789012:role/dms-read-secrets",
        },
      ],
      TargetDataProviderDescriptors: [
        {
          DataProviderIdentifier:
            "arn:aws:dms:eu-west-1:123456789012:data-provider:NEWORDERS",
          SecretsManagerSecretId:
            "arn:aws:secretsmanager:eu-west-1:123456789012:secret:new-orders-AbCdEf",
          SecretsManagerAccessRoleArn:
            "arn:aws:iam::123456789012:role/dms-read-secrets",
        },
      ],
      TransformationRules: JSON.stringify({ rules: [] }),
      SchemaConversionApplicationAttributes: {
        S3BucketPath: "s3://dms-reports/orders",
        S3BucketRoleArn: "arn:aws:iam::123456789012:role/dms-write-reports",
      },
    },
  },
);
```

Close the project in the DMS console before you change or delete it. Delete its data migrations first. Deploy doesn't notice if someone changes the data providers or the instance profile in AWS.

## Data migration

A data migration copies tables from the source to the target of a migration project:

```ts [infra/dms.ts]
import { DatabaseMigrationServiceDataMigration } from "@notation/aws/resources/database-migration-service";

export const orders = new DatabaseMigrationServiceDataMigration("dms:orders", {
  config: {
    DataMigrationName: `${app}-${stage}-orders`,
    MigrationProjectIdentifier: project.outputRef("MigrationProjectArn"),
    DataMigrationType: "full-load",
    ServiceAccessRoleArn: "arn:aws:iam::123456789012:role/dms-data-migration",
    EnableCloudwatchLogs: true,
    NumberOfJobs: 2,
    SourceDataSettings: [],
    TargetDataSettings: [{ TablePreparationMode: "do-nothing" }],
    SelectionRules: JSON.stringify({
      rules: [
        {
          "rule-type": "selection",
          "rule-id": "1",
          "rule-name": "orders",
          "object-locator": { "schema-name": "shop", "table-name": "%" },
          "rule-action": "include",
        },
      ],
    }),
  },
});
```

**Deploy doesn't start or stop the migration.** Start it in the DMS console or with the AWS CLI. Stop it there before you change or delete it. Its type can only change before the first start, and its project can't change.

**`TablePreparationMode` can delete data in the target.** `"truncate"` empties the target tables when the migration starts, and `"drop-tables-on-target"` deletes them.

A delete loses the progress and the statistics of the migration. It leaves the data in both databases.

## Event subscription

An event subscription sends events of DMS to an SNS topic:

```ts [infra/dms.ts]
import { DatabaseMigrationServiceEventSubscription } from "@notation/aws/resources/database-migration-service";

export const failures = new DatabaseMigrationServiceEventSubscription(
  "dms:failures",
  {
    config: {
      CustSubscriptionId: `${app}-${stage}-dms-failures`,
      SnsTopicArn: "arn:aws:sns:eu-west-1:123456789012:alerts",
      SourceType: "replication-task",
      EventCategoriesList: ["failure"],
      Enabled: true,
    },
  },
);
```

`SourceType` is `"replication-instance"` or `"replication-task"`. The type also allows `"replication-server"` and `"security-group"`, which AWS returns but doesn't accept. Without `SourceIdsList`, you get the events of every source of this type. `CustSubscriptionId` and `SourceIdsList` can't change.

Deploy fails if DMS can't publish to the topic. Allow `dms.amazonaws.com` in the policy of the topic.

## Connection

DMS needs a successful connection test before a replication instance can use an endpoint. This resource runs the test:

```ts [infra/dms.ts]
import { DatabaseMigrationServiceConnection } from "@notation/aws/resources/database-migration-service";

export const oldOrders = new DatabaseMigrationServiceConnection(
  "dms:old-orders",
  {
    config: {
      ReplicationInstanceArn: "arn:aws:dms:eu-west-1:123456789012:rep:ORDERS",
      EndpointArn: "arn:aws:dms:eu-west-1:123456789012:endpoint:OLDORDERS",
    },
  },
);
```

Deploy waits for the result, and fails if the test fails. **Later deploys also fail while the last test of this pair has failed.** Fix the problem, then run the test again in the DMS console.

Both ARNs are fixed. Deploy refuses a pair that already has a connection, for example from a test in the console. If someone else tests the pair just before deploy does, deploy takes the connection over. Destroying the resource deletes only the record of the connection, and keeps the endpoint and the replication instance.

## Permissions

| Resource | Permissions |
| :--- | :--- |
| Replication subnet group | `dms:CreateReplicationSubnetGroup`, `dms:DescribeReplicationSubnetGroups`, `dms:ModifyReplicationSubnetGroup`, `dms:DeleteReplicationSubnetGroup` |
| Instance profile | `dms:CreateInstanceProfile`, `dms:ListInstanceProfiles`, `dms:UpdateInstanceProfile`, `dms:DeleteInstanceProfile` |
| Migration project | `dms:CreateMigrationProject`, `dms:ListMigrationProjects`, `dms:UpdateMigrationProject`, `dms:DeleteMigrationProject` |
| Data migration | `dms:CreateDataMigration`, `dms:DescribeDataMigrations`, `dms:ModifyDataMigration`, `dms:DeleteDataMigration` |
| Event subscription | `dms:CreateEventSubscription`, `dms:DescribeEventSubscriptions`, `dms:ModifyEventSubscription`, `dms:DeleteEventSubscription` |
| Connection | `dms:TestConnection`, `dms:DescribeConnections`, `dms:DeleteConnection` |
| Every resource with `Tags` | `dms:ListTagsForResource`, `dms:AddTagsToResource`, `dms:RemoveTagsFromResource` |
| Instance profile, migration project, data migration | `iam:PassRole` for the roles |
