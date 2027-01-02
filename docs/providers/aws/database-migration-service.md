# AWS Database Migration Service

AWS Database Migration Service (DMS) copies data between databases. These resources manage homogeneous migrations, in which the source and the target have the same kind of database, and replications, which also copy between different kinds. They can test the connection of a replication instance to a database, and send notifications about DMS.

> **These resources are Untested.** They only follow AWS's documentation. Try them on a stage without production data first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) one of them, even with `--override-loss-protection`. You can still destroy them.

| Class                                                                         | Manages                                                      | Status       |
| :---------------------------------------------------------------------------- | :----------------------------------------------------------- | :----------- |
| [`DatabaseMigrationServiceReplicationSubnetGroup`](#replication-subnet-group) | The subnets that DMS can run in                              | **Untested** |
| [`DatabaseMigrationServiceInstanceProfile`](#instance-profile)                | The network and encryption settings of migration projects    | **Untested** |
| [`DatabaseMigrationServiceMigrationProject`](#migration-project)              | A source database, a target database and an instance profile | **Untested** |
| [`DatabaseMigrationServiceDataMigration`](#data-migration)                    | The tables to copy, and how to copy them                     | **Untested** |
| [`DatabaseMigrationServiceEventSubscription`](#event-subscription)            | An SNS topic that gets messages about DMS                    | **Untested** |
| [`DatabaseMigrationServiceConnection`](#connection)                           | A tested connection to a database                            | **Untested** |
| [`DatabaseMigrationServiceEndpoint`](#endpoint)                               | The address and login of a database                          | **Untested** |
| [`DatabaseMigrationServiceReplicationTask`](#replication-task)                | A copy between two endpoints                                 | **Untested** |
| [`DatabaseMigrationServiceReplicationInstance`](#replication-instance)        | The server that runs replication tasks                       | **Untested** |
| [`DatabaseMigrationServiceReplicationConfig`](#replication-config)            | A serverless copy between two endpoints                      | **Untested** |

DMS is an [optional service](./overview.md#optional-services), so install its package first:

```sh [Terminal]
@pm.add("@notation/blueprints-aws-database-migration-service")
```

Notation doesn't manage certificates or data providers. Create them outside Notation and use their ARNs in your code.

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

## Endpoint

An endpoint is the address and login of a source or target. This one is a MySQL database with its password in an environment variable:

```ts [infra/dms.ts]
import { DatabaseMigrationServiceEndpoint } from "@notation/aws/resources/database-migration-service";
import { sources } from "@notation/std/resources";

const ordersPassword = new sources.Env("dms:orders-password", {
  config: { key: "ORDERS_PASSWORD", track: "hmac" },
});

export const source = new DatabaseMigrationServiceEndpoint("dms:source", {
  config: {
    EndpointIdentifier: `${app}-${stage}-orders`,
    EndpointType: "source",
    EngineName: "mysql",
    ServerName: "orders.example.com",
    Port: 3306,
    Username: "dms",
    Password: ordersPassword.credentials.value,
  },
});
```

Set `NOTATION_TRACK_KEY` too, which `track: "hmac"` needs. [Secrets](../../core/secrets.md) describes sources and `track`.

Engines have more options in an object such as `S3Settings` or `PostgreSQLSettings`. State would store these objects as plain text, so **deploy refuses every password in them**:

| Refused                                                    | What to use instead                                                                                       |
| :--------------------------------------------------------- | :-------------------------------------------------------------------------------------------------------- |
| `Password` and `AuthPassword` in the settings of an engine | `Password` of the endpoint, or `SecretsManagerSecretId` and `SecretsManagerAccessRoleArn` in the settings |
| `AsmPassword` and `SecurityDbEncryption` of Oracle         | `SecretsManagerOracleAsmSecretId` for the first. Notation doesn't support the second                      |
| `SaslPassword` and `SslClientKeyPassword` of Kafka         | Notation doesn't support them                                                                             |
| `AfterConnectScript`                                       | Notation doesn't support it, because a script can contain a secret                                        |

`ExtraConnectionAttributes` can contain a secret too, so it takes one, as `Password` does. Deploy can't see a change of either outside Notation.

- `KmsKeyId` and `ResourceIdentifier` can't change. Deploy refuses to remove any other setting, except `Tags`.
- **AWS keeps an option that you remove from inside an object.** Set it to another value instead.
- Deploy compares each object as a whole with what AWS returns. If AWS adds a default, each deploy updates the endpoint again. Add the value to your code.
- AWS refuses an update while a task that uses the endpoint is starting or running.

## Replication task

A replication task copies tables, and can keep copying changes after that:

```ts [infra/dms.ts]
import { DatabaseMigrationServiceReplicationTask } from "@notation/aws/resources/database-migration-service";

export const copyOrders = new DatabaseMigrationServiceReplicationTask(
  "dms:copy-orders",
  {
    config: {
      ReplicationTaskIdentifier: `${app}-${stage}-orders`,
      SourceEndpointArn: source.outputRef("EndpointArn"),
      TargetEndpointArn:
        "arn:aws:dms:eu-west-1:123456789012:endpoint:NEWORDERS",
      ReplicationInstanceArn: "arn:aws:dms:eu-west-1:123456789012:rep:ORDERS",
      MigrationType: "full-load-and-cdc",
      TableMappings: JSON.stringify({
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
  },
);
```

**Deploy doesn't start or stop the task.** Start it in the DMS console. Stop it there before you change or destroy it. Deploy doesn't delete a task while it runs.

- The endpoints and `ResourceIdentifier` can't change, and deploy can't move the task to another replication instance. Only `Tags` can be removed again.
- AWS returns `ReplicationTaskSettings` with all its defaults. Deploy compares the text, so copy the returned text to your code, or leave the setting out. Otherwise each deploy tries to update the task, and fails while it runs.
- AWS's pages disagree on whether `MigrationType` can change. Deploy sends the change, and AWS might refuse it.
- **Deploy fails while the status of the task is `failed`.** Fix the task in the console first.
- Set either `CdcStartTime` or `CdcStartPosition`. Deploy can't see a change of the first outside Notation.

**Destroying a task loses its progress and statistics.** It leaves the data in both databases.

## Replication instance

A replication instance is the server that runs [replication tasks](#replication-task):

```ts [infra/dms.ts]
import { DatabaseMigrationServiceReplicationInstance } from "@notation/aws/resources/database-migration-service";

export const server = new DatabaseMigrationServiceReplicationInstance(
  "dms:server",
  {
    config: {
      ReplicationInstanceIdentifier: `${app}-${stage}-dms`,
      ReplicationInstanceClass: "dms.t3.medium",
      AllocatedStorage: 50,
      PubliclyAccessible: false,
      ReplicationSubnetGroupIdentifier: subnets.outputRef(
        "ReplicationSubnetGroupIdentifier",
      ),
      VpcSecurityGroupIds: ["sg-0a1b2c3d4e5f60001"],
      Tags: { team: "data" },
    },
  },
);
```

**You pay for the instance all the time**, also while no task runs. The outputs are `ReplicationInstanceArn`, `ReplicationInstancePrivateIpAddress` and `ReplicationInstancePublicIpAddress`.

DMS needs its service roles, such as `dms-vpc-role`, before you create an instance. Notation doesn't make them for you.

**Deploy applies each change at once, and not in the maintenance window.** A change of the class, the engine or `MultiAZ` can restart the instance and interrupt its tasks.

| Parameter                                                                                                  | Description                                                               |
| :--------------------------------------------------------------------------------------------------------- | :------------------------------------------------------------------------ |
| `ReplicationInstanceIdentifier`, `ReplicationInstanceClass`                                                | Required. The identifier has lowercase letters, digits and single hyphens |
| `PubliclyAccessible`                                                                                       | Required. Fixed. With `true`, the instance gets a public IP address       |
| `AllocatedStorage`                                                                                         | In GB. It can only grow                                                   |
| `EngineVersion`, `AllowMajorVersionUpgrade`                                                                | The second is needed for another major version                            |
| `AutoMinorVersionUpgrade`                                                                                  | On by default                                                             |
| `VpcSecurityGroupIds`, `NetworkType`, `MultiAZ`, `PreferredMaintenanceWindow`, `Tags`                      | These can change                                                          |
| `ReplicationSubnetGroupIdentifier`, `AvailabilityZone`, `KmsKeyId`, `DnsNameServers`, `ResourceIdentifier` | Fixed. `AvailabilityZone` can't go with `MultiAZ`                         |

- **Upgrades** – Deploy accepts a newer engine than `EngineVersion`, such as after an upgrade by AWS. It refuses an older one.
- **Removal** – Deploy refuses to remove an optional setting other than `Tags` and `AllowMajorVersionUpgrade`, because AWS doesn't say how. Set another value instead.
- **Fixed settings** – Declare another instance with a new ID and name, and move the tasks to it in AWS.
- **Names** – Deploy fails if the identifier is taken. After an interrupted create, check the instance in DMS, and delete it only if it is yours.

**Destroy deletes the logs and cached changes of the tasks.** AWS refuses it while the instance has tasks, so delete these first. Deploy never deletes tasks that aren't in your code.

Kerberos isn't supported, because its configuration file is free text that state would store.

## Replication config

A replication config describes a serverless replication. DMS then chooses the capacity itself, within limits:

```ts [infra/dms.ts]
import { DatabaseMigrationServiceReplicationConfig } from "@notation/aws/resources/database-migration-service";

export const serverless = new DatabaseMigrationServiceReplicationConfig(
  "dms:serverless",
  {
    config: {
      ReplicationConfigIdentifier: `${app}-${stage}-orders`,
      SourceEndpointArn: source.outputRef("EndpointArn"),
      TargetEndpointArn:
        "arn:aws:dms:eu-west-1:123456789012:endpoint:NEWORDERS",
      ReplicationType: "full-load-and-cdc",
      ComputeConfig: {
        MinCapacityUnits: 1,
        MaxCapacityUnits: 4,
        ReplicationSubnetGroupId: subnets.outputRef(
          "ReplicationSubnetGroupIdentifier",
        ),
      },
      TableMappings: JSON.stringify({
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
  },
);
```

**Deploy doesn't start or stop the replication.** Start it in the DMS console. You pay for its capacity from then on. AWS refuses an update or a destroy while it runs, so stop it there first.

AWS's pages disagree on what can change after the first start. Deploy sends your change, and AWS might refuse it. Declare another config with a new ID and identifier then.

- `MaxCapacityUnits` is required, because it limits the price. `AvailabilityZone` can't go with `MultiAZ`.
- Each update sends all settings from your code, and the members of `ComputeConfig` that AWS chose. **AWS doesn't say whether it keeps `ReplicationSettings` or `SupplementalSettings` that someone set outside Notation.** An update could reset them.
- Deploy compares `ReplicationSettings` only for the settings in your code, because AWS fills in the others.
- Deploy refuses to remove an optional setting, also one inside `ComputeConfig` or `ReplicationSettings`. Set another value instead. `ResourceIdentifier` is fixed.
- `SupplementalSettings` isn't supported, because AWS doesn't say what it can contain.

**Destroy removes the progress, the statistics and the detailed logs of the replication**, and its capacity at once. It leaves the data in both databases.

## Permissions

| Resource                                                      | Permissions                                                                                                                                       |
| :------------------------------------------------------------ | :------------------------------------------------------------------------------------------------------------------------------------------------ |
| Replication subnet group                                      | `dms:CreateReplicationSubnetGroup`, `dms:DescribeReplicationSubnetGroups`, `dms:ModifyReplicationSubnetGroup`, `dms:DeleteReplicationSubnetGroup` |
| Instance profile                                              | `dms:CreateInstanceProfile`, `dms:ListInstanceProfiles`, `dms:UpdateInstanceProfile`, `dms:DeleteInstanceProfile`                                 |
| Migration project                                             | `dms:CreateMigrationProject`, `dms:ListMigrationProjects`, `dms:UpdateMigrationProject`, `dms:DeleteMigrationProject`                             |
| Data migration                                                | `dms:CreateDataMigration`, `dms:DescribeDataMigrations`, `dms:ModifyDataMigration`, `dms:DeleteDataMigration`                                     |
| Event subscription                                            | `dms:CreateEventSubscription`, `dms:DescribeEventSubscriptions`, `dms:ModifyEventSubscription`, `dms:DeleteEventSubscription`                     |
| Connection                                                    | `dms:TestConnection`, `dms:DescribeConnections`, `dms:DeleteConnection`                                                                           |
| Endpoint                                                      | `dms:CreateEndpoint`, `dms:DescribeEndpoints`, `dms:ModifyEndpoint`, `dms:DeleteEndpoint`                                                         |
| Replication task                                              | `dms:CreateReplicationTask`, `dms:DescribeReplicationTasks`, `dms:ModifyReplicationTask`, `dms:DeleteReplicationTask`                             |
| Replication instance                                          | `dms:CreateReplicationInstance`, `dms:DescribeReplicationInstances`, `dms:ModifyReplicationInstance`, `dms:DeleteReplicationInstance`             |
| Replication config                                            | `dms:CreateReplicationConfig`, `dms:DescribeReplicationConfigs`, `dms:ModifyReplicationConfig`, `dms:DeleteReplicationConfig`                     |
| Every resource with `Tags`                                    | `dms:ListTagsForResource`, `dms:AddTagsToResource`, `dms:RemoveTagsFromResource`                                                                  |
| Instance profile, migration project, data migration, endpoint | `iam:PassRole` for the roles                                                                                                                      |
