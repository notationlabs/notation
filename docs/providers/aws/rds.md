# AWS RDS

RDS runs relational databases, including Aurora clusters. Notation manages the databases and what surrounds them, such as subnet groups, parameter groups, proxies, endpoints and snapshots.

| Class                                             | Manages                                                             | Status       |
| :------------------------------------------------ | :------------------------------------------------------------------ | :----------- |
| [`RDSDBInstance`](#db-instance)                   | A MySQL or PostgreSQL database, or an instance of an Aurora cluster | Tested       |
| [`RDSDBCluster`](#db-cluster)                     | An Aurora cluster or a Multi-AZ cluster                             | Tested       |
| [`RDSDBSubnetGroup`](#subnet-group)               | The subnets that a database can be placed in                        |              |
| [`RDSDBParameterGroup`](#parameter-groups)        | The engine's settings for DB instances                              |              |
| [`RDSDBClusterParameterGroup`](#parameter-groups) | The engine's settings for a whole cluster                           |              |
| [`RDSOptionGroup`](#option-group)                 | Optional features of the engine, such as audit logs                 |              |
| [`RDSDBProxy`](#proxy)                            | A pool of connections between your application and a database       | Tested       |
| [`RDSDBProxyTarget`](#proxy-target)               | The database that a proxy connects to                               | **Untested** |
| [`RDSDBProxyTargetGroup`](#proxy-target-group)    | The connection pool settings of a proxy                             | **Untested** |
| [`RDSDBProxyEndpoint`](#proxy-endpoint)           | Another address of a proxy, for reads or for another VPC            | **Untested** |
| [`RDSDBClusterEndpoint`](#cluster-endpoint)       | An address for some of the instances of an Aurora cluster           | Tested       |
| [`RDSDBShardGroup`](#shard-group)                 | The compute of an Aurora PostgreSQL Limitless Database              | **Untested** |
| [`RDSGlobalCluster`](#global-database)            | An Aurora database with clusters in several Regions                 | **Untested** |
| [`RDSBlueGreenDeployment`](#bluegreen-deployment) | A staging copy of a database that can take over from it             | **Untested** |
| [`RDSBranch`](#branch)                            | A temporary copy of an Aurora PostgreSQL cluster                    | **Untested** |
| [`RDSDBSnapshot`](#snapshots)                     | A backup of a DB instance, or a copy of one                         | **Untested** |
| [`RDSDBClusterSnapshot`](#snapshots)              | A backup of a DB cluster, or a copy of one                          | **Untested** |
| [`RDSEventSubscription`](#event-subscription)     | Messages to an SNS topic about events of your databases             | **Untested** |

> **The resources marked Untested only follow AWS's documentation.** Try them on a stage without production traffic first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) them, even with `--override-loss-protection`. You can still update them in place or destroy them.

The instance was tested on AWS with PostgreSQL, the cluster and its endpoint with Aurora PostgreSQL, and the proxy without a database behind it. MySQL, MariaDB, other engines and Multi-AZ clusters are untested.

RDS is an [optional service](./overview.md#optional-services), so install its package first:

```sh [Terminal]
@pm.add("@notation/blueprints-aws-rds")
```

Import the classes from the path of the service, `@notation/aws/resources/rds`.

## Changes and deletes

The tables below call a parameter **fixed** if it can't change after the resource is created. Deploy refuses such a change, and can't see one that was made outside your code. The name of each resource is fixed too, except that a new name replaces a [subnet group](#subnet-group), a [parameter group](#parameter-groups) or an [option group](#option-group).

Deploy fails if the name already exists, and never takes over a resource that it didn't create. It waits until a new database, snapshot, proxy, endpoint, shard group, global database, blue/green deployment or branch is available. It also waits until a deleted one is gone, except for a global database.

All of these resources except the blue/green deployment, the proxy target and the proxy target group take `Tags`, an object with a value for each key. You can change the tags in place.

**AWS can return a list in another order than your code**, such as the security groups of a proxy. The order doesn't matter for databases, parameter groups and option groups. For the other resources, every deploy then shows a change. If this happens, write the list in the order that AWS returned.

## DB instance

This is a PostgreSQL database with a standby in another Availability Zone. RDS makes its password and keeps it in Secrets Manager:

```ts [infra/database.ts]
import { RDSDBInstance } from "@notation/aws/resources/rds";

export const database = new RDSDBInstance("database", {
  config: {
    DBInstanceIdentifier: "shop",
    DBInstanceClass: "db.t4g.medium",
    Engine: "postgres",
    EngineVersion: "17",
    AllocatedStorage: 50,
    StorageType: "gp3",
    StorageEncrypted: true,
    MultiAZ: true,
    DBName: "shop",
    MasterUsername: "shop",
    ManageMasterUserPassword: true,
    DBSubnetGroupName: "shop-database",
    VpcSecurityGroupIds: ["sg-0123456789abcdef0"],
    BackupRetentionPeriod: 7,
    DeletionProtection: true,
    FinalDBSnapshotIdentifier: "shop-final",
  },
});
```

Other resources can use `database.outputRef("Endpoint")`, an object with the `Address` and the `Port`, and `database.outputRef("MasterUserSecretArn")`. There are also `DBInstanceArn` and `DbiResourceId`.

**A database can cost a lot, also while nobody uses it.** A stopped one is still billed for its storage, and RDS starts it again after seven days.

### Master password

Choose one of two ways to set the password. Neither puts it in the state, a plan or an error:

- **`ManageMasterUserPassword: true`** lets RDS make the password, keep it in Secrets Manager and change it every seven days. `MasterUserSecretKmsKeyId` chooses the KMS key of the secret, and can't change afterwards.
- **`MasterUserPassword`** takes a credential of a [credential source](../../core/secrets.md#external-sources). Deploy refuses a plain string, because it would end up in the state:

  ```ts [infra/database.ts]
  import { sources } from "@notation/std/resources";

  const password = new sources.Env("database-password", {
    config: { key: "DATABASE_PASSWORD", version: "1" },
  });

  // In the config of the database
  MasterUserPassword: password.credentials.value,
  ```

You can switch between the two. To switch back to `MasterUserPassword`, RDS needs a new password. RDS never returns the password, so deploy can't see that someone changed it.

### Delete a database

Deploy asks before it deletes a database, and its config must say what happens to the data:

| Parameter                   | Description                                                                                                             |
| :-------------------------- | :---------------------------------------------------------------------------------------------------------------------- |
| `DeletionProtection`        | Required. With `true`, neither deploy nor destroy can delete the database                                               |
| `FinalDBSnapshotIdentifier` | The name of the snapshot that RDS takes first. AWS bills it until you delete it                                         |
| `SkipFinalSnapshot`         | `true` to lose the data. Set either this or `FinalDBSnapshotIdentifier`                                                 |
| `DeleteAutomatedBackups`    | Whether the automated backups go too. RDS deletes them by default. `false` keeps them until their retention period ends |

To delete a database, set `DeletionProtection` to `false` and deploy. Then remove the database from your code and deploy again, or run `notation destroy`.

**RDS deletes nothing if a snapshot already has the name.** Set `FinalDBSnapshotIdentifier` to a new name, deploy, and delete the database again. This can happen when you create a database again under its old name.

**Notation never changes or deletes a database that it didn't create**, also if someone deleted yours and created another one with the same name. Deploy and destroy then fail if they would change or delete it.

If a database failed, for example because it has no network, deploy can't change it, and RDS can't take the final snapshot. If nobody needs its data, delete it in RDS without a snapshot.

### Change a database

| Parameter                                                                                                                               | Description                                                                                                                                           |
| :-------------------------------------------------------------------------------------------------------------------------------------- | :---------------------------------------------------------------------------------------------------------------------------------------------------- |
| `DBInstanceClass`                                                                                                                       | Required. Such as `"db.t4g.medium"`                                                                                                                   |
| `Engine`                                                                                                                                | Required, fixed. `"postgres"`, `"mysql"`, `"aurora-postgresql"` or `"aurora-mysql"`                                                                   |
| `EngineVersion`                                                                                                                         | Such as `"17"` or `"17.2"`. A later minor version in RDS counts as equal, because RDS can't go back                                                   |
| `AllowMajorVersionUpgrade`                                                                                                              | Must be `true` when `EngineVersion` changes to another major version                                                                                  |
| `MasterUsername`, `DBName`                                                                                                              | Fixed. The user is required                                                                                                                           |
| `AllocatedStorage`                                                                                                                      | Required. The storage in GiB. It can only grow. More storage in RDS counts as equal                                                                   |
| `MaxAllocatedStorage`                                                                                                                   | Lets RDS grow the storage up to this size. The value of `AllocatedStorage` turns this off                                                             |
| `StorageType`, `Iops`, `StorageThroughput`                                                                                              | `"gp3"`, `"gp2"`, `"io1"` or `"io2"`, and its speed                                                                                                   |
| `StorageEncrypted`, `KmsKeyId`                                                                                                          | Fixed. The KMS key needs `StorageEncrypted: true`                                                                                                     |
| `DBSubnetGroupName`, `VpcSecurityGroupIds`, `Port`, `NetworkType`                                                                       | The network. Another subnet group can move the database to another VPC, which interrupts it                                                           |
| `PubliclyAccessible`                                                                                                                    | Defaults to `false`. AWS's own default can be `true`, so deploy always sends this                                                                     |
| `MultiAZ`, `AvailabilityZone`                                                                                                           | Whether there is a standby in another zone. The zone is fixed                                                                                         |
| `DBParameterGroupName`, `OptionGroupName`                                                                                               | The [parameter group](#parameter-groups) and the [option group](#option-group)                                                                        |
| `BackupRetentionPeriod`                                                                                                                 | Days, up to `35`. `0` turns the automated backups off and deletes them, so deploy only changes it to `0` together with `DeleteAutomatedBackups: true` |
| `PreferredBackupWindow`, `PreferredMaintenanceWindow`                                                                                   | In UTC, such as `"03:00-04:00"` and `"sun:04:30-sun:05:30"`                                                                                           |
| `AutoMinorVersionUpgrade`, `EngineLifecycleSupport`, `CACertificateIdentifier`, `CopyTagsToSnapshot`, `EnableIAMDatabaseAuthentication` | As in the RDS API                                                                                                                                     |
| `MonitoringInterval`, `MonitoringRoleArn`                                                                                               | Enhanced Monitoring. An interval above `0` needs the role                                                                                             |
| `DatabaseInsightsMode`, `EnablePerformanceInsights`, `PerformanceInsightsKMSKeyId`, `PerformanceInsightsRetentionPeriod`                | Performance data. The key must be an ARN                                                                                                              |
| `EnableCloudwatchLogsExports`                                                                                                           | The logs to send to CloudWatch, such as `["postgresql"]`                                                                                              |
| `ApplyImmediately`                                                                                                                      | Defaults to `true`. With `false`, a change that needs the maintenance window waits for it, and deploy doesn't                                         |

**A change starts at once by default, and can restart the database.** RDS then also starts every other change that waits for the maintenance window. Set `ApplyImmediately` to `false` to wait for the window. Some changes, such as a new port, still start at once.

RDS doesn't show that some changes wait for the window. With `ApplyImmediately: false`, deploy refuses them before it changes the database:

- **A DB instance:** `NetworkType`, and `VpcSecurityGroupIds` together with a new `DBSubnetGroupName`
- **A DB cluster:** `DBSubnetGroupName`, `NetworkType`, `DBClusterInstanceClass`, `EngineLifecycleSupport`, `AutoMinorVersionUpgrade`, `BacktrackWindow`, monitoring and performance data

To make such a change, set `ApplyImmediately` to `true` and deploy when an interruption is acceptable.

Deploy waits until RDS shows the change. If RDS cancels an upgrade, deploy fails and tells you to check the events of the database.

Deploy refuses a change that would replace the database, such as another name or engine, and never makes the storage smaller. If your code no longer sets a parameter, deploy fails too, because AWS doesn't say how to return it to its default. Set the value that you want instead.

Deploy can't see that someone changed a fixed parameter. It fails if RDS reports that the database itself failed, for example because it can't reach its KMS key.

## DB cluster

An Aurora cluster holds the data, and its instances answer the queries. Declare the cluster first, and then at least one instance in it:

```ts [infra/database.ts]
import { RDSDBCluster, RDSDBInstance } from "@notation/aws/resources/rds";

const cluster = new RDSDBCluster("cluster", {
  config: {
    DBClusterIdentifier: "shop",
    Engine: "aurora-postgresql",
    EngineVersion: "17.4",
    DatabaseName: "shop",
    MasterUsername: "shop",
    ManageMasterUserPassword: true,
    StorageEncrypted: true,
    DBSubnetGroupName: "shop-database",
    VpcSecurityGroupIds: ["sg-0123456789abcdef0"],
    ServerlessV2ScalingConfiguration: { MinCapacity: 0.5, MaxCapacity: 8 },
    DeletionProtection: true,
    FinalDBSnapshotIdentifier: "shop-final",
  },
});

export const writer = new RDSDBInstance("writer", {
  config: {
    DBInstanceIdentifier: "shop-1",
    DBClusterIdentifier: cluster.outputRef("DBClusterIdentifier"),
    DBInstanceClass: "db.serverless",
    Engine: "aurora-postgresql",
  },
});
```

`Endpoint` is the address of the writer, and `ReaderEndpoint` spreads connections over the readers. The other outputs are `DBClusterArn`, `DbClusterResourceId` and `MasterUserSecretArn`.

The [password](#master-password), the [delete](#delete-a-database) and the [changes](#change-a-database) work as for a DB instance. The cluster decides most settings of its instances. An instance takes only its class, zone, parameter group, maintenance window, `PromotionTier`, `PubliclyAccessible`, `AutoMinorVersionUpgrade`, monitoring and certificate, and deploy refuses the rest. `DBSubnetGroupName` of an instance must be the one of the cluster.

**Destroying an instance keeps the data, and destroying the cluster deletes it.** Deploy refuses to delete a cluster that still has instances, also those that Aurora Auto Scaling added, or that is part of a global database.

With the engine `"postgres"` or `"mysql"` you get a Multi-AZ cluster, whose three instances RDS makes itself. It needs `DBClusterInstanceClass`, `AllocatedStorage`, `StorageType` and `Iops`, and its name can have 52 characters.

These parameters are only for clusters:

| Parameter                                               | Description                                                                                                   |
| :------------------------------------------------------ | :------------------------------------------------------------------------------------------------------------ |
| `DatabaseName`, `CharacterSetName`, `AvailabilityZones` | Fixed                                                                                                         |
| `DBClusterParameterGroupName`                           | The [cluster parameter group](#parameter-groups)                                                              |
| `DBInstanceParameterGroupName`                          | The group that the instances get with a new major version                                                     |
| `ServerlessV2ScalingConfiguration`                      | The capacity of `db.serverless` instances. `SecondsUntilAutoPause` needs a `MinCapacity` of `0`               |
| `StorageType`                                           | `"aurora"` or `"aurora-iopt1"` for Aurora                                                                     |
| `EnableHttpEndpoint`                                    | Whether the RDS Data API can reach an Aurora cluster                                                          |
| `BacktrackWindow`                                       | Seconds that Aurora MySQL can go back. Set it when you create the cluster, because RDS can't turn it on later |

### What databases leave out

Use another tool for these, and don't declare such a database in Notation:

- Engines other than MySQL and PostgreSQL, RDS Custom and Aurora Serverless v1
- Read replicas, restores from a backup, and clusters in a global database or with write forwarding
- IAM roles of a database, such as for imports from S3, and Active Directory domains
- CPU options, extra storage volumes, dedicated log volumes, capacity reservations and express configuration
- Renames, and to stop, start, reboot, fail over or rotate the password

## Subnet group

A subnet group tells RDS which subnets of a VPC a database can use. Create the group here, then give its name to the database:

```ts [infra/database.ts]
import { RDSDBSubnetGroup } from "@notation/aws/resources/rds";

export const subnets = new RDSDBSubnetGroup("subnets", {
  config: {
    DBSubnetGroupName: "shop-database",
    DBSubnetGroupDescription: "Private subnets of the shop",
    Subnets: [
      { SubnetIdentifier: "subnet-0fedcba9876543210" },
      { SubnetIdentifier: "subnet-0123456789abcdef0" },
    ],
  },
});
```

| Parameter                  | Description                                                                                                                            |
| :------------------------- | :------------------------------------------------------------------------------------------------------------------------------------- |
| `DBSubnetGroupName`        | Required. Up to 255 lowercase letters, digits, periods, underscores, spaces and hyphens, starting with a letter. It can't be `default` |
| `DBSubnetGroupDescription` | Required. It can't be empty                                                                                                            |
| `Subnets`                  | Required. Up to 20 subnets of one VPC, in at least two Availability Zones. Each is an object with a `SubnetIdentifier`                 |

Deploy can change the description, the subnets and the tags in place. The order of the subnets doesn't matter.

**A new name replaces the group.** Deploy deletes the old group before it creates the new one. AWS refuses to delete a group while a database uses it, so move the database to another group first. A subnet group is free and holds no data.

## Parameter groups

A parameter group holds settings of the engine, such as the memory for a query. `RDSDBParameterGroup` is for DB instances, and `RDSDBClusterParameterGroup` for the whole of an Aurora or Multi-AZ cluster. On Aurora, a value in an instance's group wins over the cluster's group.

```ts [infra/database.ts]
import { RDSDBParameterGroup } from "@notation/aws/resources/rds";

export const settings = new RDSDBParameterGroup("settings", {
  config: {
    DBParameterGroupName: "shop-17",
    DBParameterGroupFamily: "postgres17",
    Description: "Settings of the shop",
    Parameters: [
      { ParameterName: "work_mem", ParameterValue: "8192" },
      { ParameterName: "max_connections", ParameterValue: "200" },
    ],
  },
});
```

| Parameter                                               | Description                                                                                                              |
| :------------------------------------------------------ | :----------------------------------------------------------------------------------------------------------------------- |
| `DBParameterGroupName` or `DBClusterParameterGroupName` | Required. Up to 255 lowercase letters, digits and single hyphens, starting with a letter                                 |
| `DBParameterGroupFamily`                                | Required. The engine and its major version, such as `"postgres17"` or `"aurora-postgresql17"`                            |
| `Description`                                           | Required                                                                                                                 |
| `Parameters`                                            | The settings that differ from the engine's defaults. Each has a `ParameterName`, a `ParameterValue` and an `ApplyMethod` |

**Deploy manages every parameter of the group.** It resets a parameter that isn't in your code, also one that someone else set. Write a value as RDS returns it, or every deploy shows a change.

**A change reaches every database that uses the group.** A dynamic parameter changes at once. A static one, such as `max_connections`, changes when you reboot the instances, because deploy never does. Set `ApplyMethod` to `"pending-reboot"` to keep a dynamic parameter for the next reboot too.

Another family or description needs a new group, so change the name as well. Deploy creates the new group, moves the databases in your code to it, and then deletes the old one. RDS keeps a group that a database still uses.

AWS says to wait five minutes after you create or change a group, before you create the first database with it. Otherwise the database can start with other values. Deploy doesn't wait, so deploy the group first.

The values are visible in the state and in plans, so don't put a secret in them.

## Option group

An option group turns on features that some engines have, such as the audit log of MySQL. Aurora and PostgreSQL don't use option groups:

```ts [infra/database.ts]
import { RDSOptionGroup } from "@notation/aws/resources/rds";

export const options = new RDSOptionGroup("options", {
  config: {
    OptionGroupName: "shop-mysql-80",
    EngineName: "mysql",
    MajorEngineVersion: "8.0",
    OptionGroupDescription: "Audit log of the shop",
    Options: [
      {
        OptionName: "MARIADB_AUDIT_PLUGIN",
        OptionSettings: [{ Name: "SERVER_AUDIT_EVENTS", Value: "CONNECT" }],
      },
    ],
  },
});
```

| Parameter                          | Description                                                                                                                                   |
| :--------------------------------- | :-------------------------------------------------------------------------------------------------------------------------------------------- |
| `OptionGroupName`                  | Required. Up to 255 lowercase letters, digits and single hyphens, starting with a letter                                                      |
| `EngineName`, `MajorEngineVersion` | Required. Such as `"mysql"` and `"8.0"`                                                                                                       |
| `OptionGroupDescription`           | Required                                                                                                                                      |
| `Options`                          | The options that are on. Each has an `OptionName`, and can have a `Port`, `OptionVersion`, `OptionSettings` and `VpcSecurityGroupMemberships` |
| `ApplyImmediately`                 | Whether the databases get a change at once. Defaults to `true`. An option with a port needs `true`                                            |

**Deploy manages every option of the group.** It removes an option that isn't in your code, and gives a setting that isn't there its default.

**A change reaches every database that uses the group.** Some changes restart them, such as to remove the audit plugin.

Another engine, version or description needs a new group, so change the name as well. RDS keeps a group that a database or a snapshot still uses. Automated snapshots count too, so an old group can stay until they expire.

**Notation refuses a setting that holds a secret**, such as `AGENT_REGISTRATION_PASSWORD` of Oracle's `OEM_AGENT`, because its value would end up in the state. Manage an option group with such a setting with another tool.

## Proxy

Many short connections, such as those of Lambda functions, can exhaust a database. A proxy shares a smaller number of database connections between them:

```ts [infra/database.ts]
import { RDSDBProxy } from "@notation/aws/resources/rds";

export const proxy = new RDSDBProxy("proxy", {
  config: {
    DBProxyName: "shop-proxy",
    EngineFamily: "POSTGRESQL",
    RoleArn: "arn:aws:iam::123456789012:role/shop-proxy",
    VpcSubnetIds: ["subnet-0123456789abcdef0", "subnet-0fedcba9876543210"],
    VpcSecurityGroupIds: ["sg-0123456789abcdef0"],
    DefaultAuthScheme: "IAM_AUTH",
    Auth: [],
    RequireTLS: true,
    DebugLogging: false,
  },
});
```

**A new proxy has no database.** Connect one with a [proxy target](#proxy-target). To change the settings of the connection pool, use a [proxy target group](#proxy-target-group).

| Parameter                     | Description                                                                                          |
| :---------------------------- | :--------------------------------------------------------------------------------------------------- |
| `DBProxyName`                 | Required, fixed. 1 to 63 letters, digits and hyphens, starting with a letter                         |
| `EngineFamily`                | Required, fixed. `"MYSQL"`, `"POSTGRESQL"` or `"SQLSERVER"`                                          |
| `RoleArn`                     | Required. The role that the proxy uses to read the secrets or to sign in with IAM                    |
| `VpcSubnetIds`                | Required, fixed. Subnets in at least two Availability Zones of a VPC                                 |
| `VpcSecurityGroupIds`         | Required. The VPC security groups                                                                    |
| `DefaultAuthScheme`           | Required. `"IAM_AUTH"` to sign in to the database with IAM, or `"NONE"` to use the secrets in `Auth` |
| `Auth`                        | Required. A list of the secrets that the proxy signs in with. It can only be empty with `"IAM_AUTH"` |
| `RequireTLS`                  | Required. Whether clients must use TLS                                                               |
| `DebugLogging`                | Required. Whether the proxy logs details of queries                                                  |
| `IdleClientTimeout`           | Seconds before the proxy closes an idle connection, up to `28800`. Defaults to `1800`                |
| `EndpointNetworkType`         | Fixed. `"IPV4"`, `"IPV6"` or `"DUAL"`. Defaults to `"IPV4"`                                          |
| `TargetConnectionNetworkType` | Fixed. `"IPV4"` or `"IPV6"`. Defaults to `"IPV4"`                                                    |

Each entry in `Auth` can have `AuthScheme`, `SecretArn`, `IAMAuth` and `ClientPasswordAuthType`. Deploy ignores the ones that you leave out, so it doesn't notice if someone sets them in AWS.

RDS probably turns `DebugLogging` off after 24 hours. If your code has `true`, the next deploy turns it on again.

Destroying a proxy also deletes all of its endpoints, and clients can't connect through it anymore. The database stays. **AWS bills a proxy by the size of its database, even without traffic.**

## Proxy target

A proxy only accepts queries when it is connected to a database. This connects the [proxy](#proxy) from above to a DB instance:

```ts [infra/database.ts]
import { RDSDBProxyTarget } from "@notation/aws/resources/rds";

export const proxyTarget = new RDSDBProxyTarget("proxy-target", {
  config: {
    DBProxyName: proxy.outputRef("DBProxyName"),
    DBInstanceIdentifier: "shop",
  },
});
```

| Parameter              | Description                                                            |
| :--------------------- | :--------------------------------------------------------------------- |
| `DBProxyName`          | Required, fixed. The proxy                                             |
| `DBInstanceIdentifier` | Fixed. The DB instance. Set either this or `DBClusterIdentifier`       |
| `DBClusterIdentifier`  | Fixed. The DB cluster. The proxy then connects to all of its instances |

A proxy has one database. Deploy fails if the proxy already has any, so it never takes over a connection that someone else made.

Deploy waits up to about 20 minutes until the proxy can connect to the database. If it can't, deploy fails with the reason that RDS gives, such as a secret that the proxy can't read. The target stays registered, so **the next deploy only checks that the target exists, and doesn't check the connection again**. Look at the state of the target in RDS after you fix the cause.

If you declare a cluster and its instances in the same app, call `proxyTarget.dependOn(instance)` for an [explicit order](../../core/resources.md). The proxy can't connect to a cluster without instances, so deploy doesn't wait for such a cluster.

**Destroying the target cuts off all clients of the proxy.** The database and its data stay. To move a proxy to another database, remove the target and deploy, and then add the new one. The proxy has no database in between. To avoid that, make a second proxy and move the clients to it.

## Proxy target group

RDS makes a target group named `default` with each proxy. The group has the settings of the connection pool:

```ts [infra/database.ts]
import { RDSDBProxyTargetGroup } from "@notation/aws/resources/rds";

export const pool = new RDSDBProxyTargetGroup("pool", {
  config: {
    DBProxyName: proxy.outputRef("DBProxyName"),
    MaxConnectionsPercent: 60, // <- leaves 40% for clients without the proxy
    MaxIdleConnectionsPercent: 20,
  },
});
```

| Parameter                   | Description                                                                                                                      |
| :-------------------------- | :------------------------------------------------------------------------------------------------------------------------------- |
| `DBProxyName`               | Required, fixed. The proxy                                                                                                       |
| `MaxConnectionsPercent`     | Required. The most connections that the proxy opens, as a percentage of the `max_connections` of the database. `1` to `100`      |
| `MaxIdleConnectionsPercent` | Required. The most idle connections that the proxy keeps. Not higher than `MaxConnectionsPercent`                                |
| `ConnectionBorrowTimeout`   | How many seconds a client waits for a free connection, up to `300`. Defaults to `120`                                            |
| `SessionPinningFilters`     | `["EXCLUDE_VARIABLE_SETS"]` lets clients share a connection after they set a variable. Only for MySQL. Defaults to an empty list |

The output is `TargetGroupArn`.

Deploy fails if someone else already changed the settings of the group, unless they are equal to your code. To take such a group over, first deploy the settings that the group has.

**Destroying the resource leaves the settings as they are.** RDS has no call that resets them, and the defaults could open more connections than your database has left. Deploy the settings that you want before you remove the resource.

- **Notation doesn't manage the initialization query of the group** (`InitQuery`). The query can contain a secret, which the state would show as text. Deploy sends an existing query back to RDS with each update, so that the query stays.
- **It isn't known whether RDS removes a filter when `SessionPinningFilters` becomes empty.** If RDS keeps the filter, every deploy shows a change.

## Proxy endpoint

This endpoint only takes reads, and sends them to the reader instances of the cluster behind the proxy:

```ts [infra/database.ts]
import { RDSDBProxyEndpoint } from "@notation/aws/resources/rds";

export const reports = new RDSDBProxyEndpoint("reports", {
  config: {
    DBProxyEndpointName: "shop-reports",
    DBProxyName: "shop-proxy",
    VpcSubnetIds: ["subnet-0123456789abcdef0", "subnet-0fedcba9876543210"],
    VpcSecurityGroupIds: ["sg-0123456789abcdef0"],
    TargetRole: "READ_ONLY",
  },
});
```

| Parameter             | Description                                                                                       |
| :-------------------- | :------------------------------------------------------------------------------------------------ |
| `DBProxyEndpointName` | Required, fixed. 1 to 63 letters, digits and hyphens, starting with a letter                      |
| `DBProxyName`         | Required, fixed. The proxy                                                                        |
| `VpcSubnetIds`        | Required, fixed. They can be in another VPC of the same Region                                    |
| `VpcSecurityGroupIds` | Required. The only parameter that can change, except for the tags                                 |
| `TargetRole`          | Fixed. `"READ_WRITE"` or `"READ_ONLY"`, which needs a reader instance. Defaults to `"READ_WRITE"` |
| `EndpointNetworkType` | Fixed. `"IPV4"`, `"IPV6"` or `"DUAL"`. Defaults to `"IPV4"`                                       |

AWS bills each endpoint. A proxy can have 20 of them.

## Cluster endpoint

An [Aurora cluster](#db-cluster) has an address for its writer and another for its readers. A custom endpoint is a further address for the instances that you choose:

```ts [infra/database.ts]
import { RDSDBClusterEndpoint } from "@notation/aws/resources/rds";

export const analytics = new RDSDBClusterEndpoint("analytics", {
  config: {
    DBClusterEndpointIdentifier: "shop-analytics",
    DBClusterIdentifier: "shop",
    CustomEndpointType: "READER",
    StaticMembers: ["shop-reader-3"],
  },
});
```

| Parameter                     | Description                                                                     |
| :---------------------------- | :------------------------------------------------------------------------------ |
| `DBClusterEndpointIdentifier` | Required, fixed. At most 63 characters, in lowercase                            |
| `DBClusterIdentifier`         | Required, fixed. The Aurora cluster                                             |
| `CustomEndpointType`          | Required. `"READER"` or `"ANY"`. AWS's documentation disagrees about `"WRITER"` |
| `StaticMembers`               | The instances in the endpoint. New instances don't join it                      |
| `ExcludedMembers`             | The instances to leave out. All other instances of the type are in the endpoint |

Set either `StaticMembers` or `ExcludedMembers`. You can change the members while clients are connected. A cluster can have 5 custom endpoints by default.

## Shard group

A shard group is the routers and shards of an Aurora PostgreSQL Limitless Database. The cluster must already use a `-limitless` engine version:

```ts [infra/database.ts]
import { RDSDBShardGroup } from "@notation/aws/resources/rds";

export const shards = new RDSDBShardGroup("shards", {
  config: {
    DBShardGroupIdentifier: "shop-shards",
    DBClusterIdentifier: "shop-limitless",
    MinACU: 16,
    MaxACU: 64,
    PubliclyAccessible: false,
  },
});
```

| Parameter                | Description                                                                                        |
| :----------------------- | :------------------------------------------------------------------------------------------------- |
| `DBShardGroupIdentifier` | Required, fixed. 1 to 63 letters, digits and hyphens, starting with a letter                       |
| `DBClusterIdentifier`    | Required, fixed. The cluster, which can have a single shard group                                  |
| `MinACU`, `MaxACU`       | Required. The range of the capacity of the whole group, from `16` to `6144` Aurora capacity units  |
| `ComputeRedundancy`      | The number of standbys of each shard, `0`, `1` or `2`. Defaults to `0`                             |
| `PubliclyAccessible`     | Fixed. Whether the address is public. Set it, because AWS's documentation disagrees on the default |

**Destroying a shard group deletes its routers and shards, so clients can't reach the database.** AWS keeps the storage of the cluster. AWS only deletes the cluster after its shard group.

If a change of the capacity needs a restart, restart the shard group yourself. Deploy doesn't do it. Deploy can also finish before the change does, because AWS doesn't document the statuses in between.

## Global database

A global database joins a primary Aurora cluster with read-only clusters in other Regions. Create it empty, then create its clusters in it with another tool:

```ts [infra/database.ts]
import { RDSGlobalCluster } from "@notation/aws/resources/rds";

export const world = new RDSGlobalCluster("world", {
  config: {
    GlobalClusterIdentifier: "shop-world",
    Engine: "aurora-postgresql",
    EngineVersion: "16.6",
    StorageEncrypted: true,
    DeletionProtection: true,
  },
});
```

| Parameter                   | Description                                                                                                                            |
| :-------------------------- | :------------------------------------------------------------------------------------------------------------------------------------- |
| `GlobalClusterIdentifier`   | Required, fixed. In lowercase                                                                                                          |
| `Engine`                    | Fixed. `"aurora-mysql"` or `"aurora-postgresql"`                                                                                       |
| `EngineVersion`             | Required. The full version, as AWS returns it                                                                                          |
| `DeletionProtection`        | Required. Whether AWS refuses to delete the global database                                                                            |
| `DatabaseName`              | Fixed. The name of the database that Aurora creates                                                                                    |
| `StorageEncrypted`          | Fixed. Whether the storage is encrypted                                                                                                |
| `EngineLifecycleSupport`    | Fixed. `"open-source-rds-extended-support"`, which is the default and can cost extra, or `"open-source-rds-extended-support-disabled"` |
| `SourceDBClusterIdentifier` | Don't set it. AWS refuses it together with `EngineVersion`, so Notation can't make an existing cluster global                          |

**Changing `EngineVersion` upgrades every cluster in the global database at once.** This works for minor versions of Aurora PostgreSQL. Deploy can finish before the upgrade does. Make a major upgrade with another tool, then change your code to the new version.

Deploy doesn't switch to another primary cluster, and doesn't remove clusters. To destroy the global database, set `DeletionProtection` to `false` and deploy, remove its clusters with another tool with the primary last, then destroy it. AWS refuses to delete it otherwise.

## Blue/green deployment

A blue/green deployment makes a copy of a production database and keeps it in step. You can upgrade and test the copy, which AWS calls green, and then switch production to it:

```ts [infra/database.ts]
import { RDSBlueGreenDeployment } from "@notation/aws/resources/rds";

export const upgrade = new RDSBlueGreenDeployment("upgrade", {
  config: {
    BlueGreenDeploymentName: "shop-postgres-17",
    Source: "arn:aws:rds:eu-west-1:123456789012:db:shop",
    TargetEngineVersion: "17.4",
    TargetDBParameterGroupName: "shop-postgres-17",
  },
});
```

**Deploy never switches production to the copy.** Do this yourself in the AWS console when the copy is ready.

| Parameter                                                    | Description                                                                         |
| :----------------------------------------------------------- | :---------------------------------------------------------------------------------- |
| `BlueGreenDeploymentName`                                    | Required. 1 to 60 letters, digits and single hyphens, starting with a letter        |
| `Source`                                                     | Required. The ARN of the DB instance, DB cluster or global database                 |
| `TargetEngineVersion`                                        | The engine version of the copy                                                      |
| `TargetDBParameterGroupName`                                 | The parameter group of the databases in the copy                                    |
| `TargetDBClusterParameterGroupName`                          | The parameter group of the copied Aurora cluster                                    |
| `TargetDBInstanceClass`                                      | The instance class of the copy, such as `"db.m7g.large"`. Not for Aurora            |
| `TargetStorageType`, `TargetIops`, `TargetStorageThroughput` | The storage of the copy                                                             |
| `TargetAllocatedStorage`                                     | The storage of the copy in GiB, at least 1.2 times the storage in use               |
| `UpgradeTargetStorageConfig`                                 | Whether to move the copy to the preferred storage file system                       |
| `TargetResourceConfigurations`                               | Up to 20 entries with a `SourceArn` and the `TargetKmsKeyId` that encrypts its copy |

All parameters are fixed. Deploy only checks that the deployment still exists, and doesn't manage its tags.

**Destroying the deployment deletes neither the production database nor the copy.** AWS bills the copy until you delete it yourself. After a switch, the old production database stays too, and is billed as well. The old cluster of an Aurora database is read-only until you destroy the deployment, and can accept writes afterwards.

## Branch

A branch is a copy of an Aurora cluster that has its own endpoint, for example to try a migration. Branches are in preview for Aurora PostgreSQL 17 and later, in `us-east-2`, `eu-central-1` and `ap-south-1`:

```ts [infra/database.ts]
import { RDSBranch } from "@notation/aws/resources/rds";

export const migration = new RDSBranch("migration", {
  config: {
    DBClusterIdentifier: "shop",
    BranchName: "try-migration",
    TtlSeconds: 604800, // <- 7 days
    ScalingConfiguration: { MaxCapacity: 4, SecondsUntilAutoPause: 300 },
  },
});
```

**A branch expires, and AWS then deletes it with its data.** If the class is still in your code, the next deploy creates a new copy of the cluster.

| Parameter              | Description                                                                                                                                                         |
| :--------------------- | :------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `DBClusterIdentifier`  | Required, fixed. The cluster to copy                                                                                                                                |
| `BranchName`           | Required, fixed. 1 to 63 letters, digits and hyphens, starting with a letter                                                                                        |
| `SourceBranchName`     | Fixed. Another branch to copy instead of the cluster. It can't be a copy of a branch itself. Leave out `TtlSeconds`, because the new branch expires with its source |
| `TtlSeconds`           | Fixed. How long the branch lives, from `3600` to `7776000`. Defaults to `86400`, which is a day                                                                     |
| `ScalingConfiguration` | Fixed. `MaxCapacity` is up to 64 Aurora capacity units. `SecondsUntilAutoPause` is how long an idle branch waits before it pauses                                   |

The outputs are `BranchArn`, `Endpoint`, `Port` and `BranchExpiryTime`.

**Destroying a branch deletes its database.** The cluster stays as it is. Delete the branches that were made from a branch first.

## Snapshots

A snapshot is a backup that stays until someone deletes it. The automated backups of a database expire instead. This takes a snapshot of a DB instance before a migration:

```ts [infra/backups.ts]
import { RDSDBSnapshot } from "@notation/aws/resources/rds";

export const beforeMigration = new RDSDBSnapshot("before-migration", {
  config: {
    DBSnapshotIdentifier: "shop-before-migration",
    DBInstanceIdentifier: "shop",
    Tags: { team: "shop" },
  },
});
```

Use `RDSDBClusterSnapshot` for an Aurora or Multi-AZ DB cluster. To copy a snapshot instead of taking one, name the snapshot to copy:

```ts [infra/backups.ts]
import { RDSDBClusterSnapshot } from "@notation/aws/resources/rds";

export const copy = new RDSDBClusterSnapshot("copy", {
  config: {
    DBClusterSnapshotIdentifier: "shop-copy",
    SourceDBClusterSnapshotIdentifier: "shop-2026-12-01",
    KmsKeyId: "alias/backups",
  },
});
```

| `RDSDBSnapshot`              | `RDSDBClusterSnapshot`              | Description                                                                                        |
| :--------------------------- | :---------------------------------- | :------------------------------------------------------------------------------------------------- |
| `DBSnapshotIdentifier`       | `DBClusterSnapshotIdentifier`       | Required, fixed. The name of the snapshot in lowercase. Up to 255 characters, or 63 for a cluster  |
| `DBInstanceIdentifier`       | `DBClusterIdentifier`               | Fixed. The database to back up. Set either this or the source below                                |
| `SourceDBSnapshotIdentifier` | `SourceDBClusterSnapshotIdentifier` | Fixed. The snapshot to copy. Use its ARN for a snapshot of another Region or account               |
| `KmsKeyId`                   | `KmsKeyId`                          | Fixed. The KMS key that encrypts a copy                                                            |
| `OptionGroupName`            |                                     | Fixed. The option group of a copy                                                                  |
| `SharedAccounts`             | `SharedAccounts`                    | The IDs of up to 20 AWS accounts that can copy and restore the snapshot. Defaults to an empty list |
| `AllowDeletion`              | `AllowDeletion`                     | Whether deploy and destroy may delete the snapshot. Defaults to `false`                            |

The outputs are `SnapshotCreateTime`, and `DBSnapshotArn` or `DBClusterSnapshotArn`.

### Delete a snapshot

**Deploy and destroy refuse to delete a snapshot until you allow it**, because the snapshot can be the last copy of your data. To delete one:

1. Set `AllowDeletion: true` and deploy.
2. Remove the snapshot from your code and deploy again, or run `notation destroy`. Notation still asks you to approve the loss.

Notation compares the creation time before it deletes or changes a snapshot. If someone deleted your snapshot and made another with the same name, deploy and destroy leave that one alone. A deploy that changes a setting then fails, also if it only sets `AllowDeletion`.

**If someone deletes the snapshot outside Notation, the next deploy takes a new one with the data of today.** The old data is lost. Remove the resource from your code if you don't want a new snapshot.

### Share and copy

Deploy shares the snapshot with exactly the accounts in `SharedAccounts`. It removes an account that someone else added, and makes a public snapshot private. An account that restores an encrypted snapshot also needs access to its KMS key. RDS can't share a snapshot that uses the default key `aws/rds`. If RDS refuses to share a new snapshot, deploy still records the snapshot, and the next deploy tries again.

Deploy removes a tag that isn't in your code, also one that RDS copied from the database.

Notation can't upgrade the engine version of a snapshot, make a snapshot public, or store it in a Local Zone or on an Outpost.

AWS bills the storage of a snapshot until you delete it, also after the database is gone.

## Event subscription

This sends a message to an SNS topic when a database fails or fails over:

```ts [infra/alerts.ts]
import { RDSEventSubscription } from "@notation/aws/resources/rds";

export const failures = new RDSEventSubscription("failures", {
  config: {
    SubscriptionName: "shop-failures",
    SnsTopicArn: "arn:aws:sns:eu-west-1:123456789012:alerts",
    SourceType: "db-instance",
    EventCategories: ["failure", "failover"],
    Enabled: true,
  },
});
```

| Parameter          | Description                                                                                                     |
| :----------------- | :-------------------------------------------------------------------------------------------------------------- |
| `SubscriptionName` | Required and fixed. Less than 255 characters, without capital letters                                           |
| `SnsTopicArn`      | Required. A standard topic, not a FIFO topic. Its policy must let RDS publish to it                             |
| `EventCategories`  | Required. The kinds of events, which depend on `SourceType`                                                     |
| `Enabled`          | Required. Whether RDS sends the events                                                                          |
| `SourceType`       | The kind of resource, such as `"db-instance"` or `"db-cluster"`. Can't be removed from your code once it is set |
| `SourceIds`        | Fixed. The names of the resources. Needs a `SourceType`. Without it, RDS sends the events of all resources      |

RDS can send events late, in another order or not at all, so don't rely on them alone. Deploy fails if the topic is missing or RDS can't publish to it. Destroying the subscription only stops the messages.

## Permissions

Deploy needs these permissions of `rds`, and `ListTagsForResource`, `AddTagsToResource` and `RemoveTagsFromResource` for the tags:

| Class                        | Permissions                                                                                                                                                                                          |
| :--------------------------- | :--------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `RDSDBInstance`              | `CreateDBInstance`, `DescribeDBInstances`, `ModifyDBInstance`, `DeleteDBInstance`, `CreateDBSnapshot`, and those listed below                                                                        |
| `RDSDBCluster`               | `CreateDBCluster`, `DescribeDBClusters`, `ModifyDBCluster`, `DeleteDBCluster`, `CreateDBClusterSnapshot`, `EnableHttpEndpoint`, `DisableHttpEndpoint`, and those listed below                        |
| `RDSDBParameterGroup`        | `CreateDBParameterGroup`, `DescribeDBParameterGroups`, `DescribeDBParameters`, `ModifyDBParameterGroup`, `ResetDBParameterGroup`, `DeleteDBParameterGroup`                                           |
| `RDSDBClusterParameterGroup` | `CreateDBClusterParameterGroup`, `DescribeDBClusterParameterGroups`, `DescribeDBClusterParameters`, `ModifyDBClusterParameterGroup`, `ResetDBClusterParameterGroup`, `DeleteDBClusterParameterGroup` |
| `RDSOptionGroup`             | `CreateOptionGroup`, `DescribeOptionGroups`, `ModifyOptionGroup`, `DeleteOptionGroup`                                                                                                                |
| `RDSDBSubnetGroup`           | `CreateDBSubnetGroup`, `DescribeDBSubnetGroups`, `ModifyDBSubnetGroup`, `DeleteDBSubnetGroup`                                                                                                        |
| `RDSDBProxy`                 | `CreateDBProxy`, `DescribeDBProxies`, `ModifyDBProxy`, `DeleteDBProxy`, and `iam:PassRole` for `RoleArn`                                                                                             |
| `RDSDBProxyTarget`           | `RegisterDBProxyTargets`, `DescribeDBProxyTargets`, `DeregisterDBProxyTargets`                                                                                                                       |
| `RDSDBProxyTargetGroup`      | `DescribeDBProxyTargetGroups`, `ModifyDBProxyTargetGroup`                                                                                                                                            |
| `RDSDBProxyEndpoint`         | `CreateDBProxyEndpoint`, `DescribeDBProxyEndpoints`, `ModifyDBProxyEndpoint`, `DeleteDBProxyEndpoint`                                                                                                |
| `RDSDBClusterEndpoint`       | `CreateDBClusterEndpoint`, `DescribeDBClusterEndpoints`, `ModifyDBClusterEndpoint`, `DeleteDBClusterEndpoint`                                                                                        |
| `RDSDBShardGroup`            | `CreateDBShardGroup`, `DescribeDBShardGroups`, `ModifyDBShardGroup`, `DeleteDBShardGroup`                                                                                                            |
| `RDSGlobalCluster`           | `CreateGlobalCluster`, `DescribeGlobalClusters`, `ModifyGlobalCluster`, `DeleteGlobalCluster`                                                                                                        |
| `RDSBlueGreenDeployment`     | `CreateBlueGreenDeployment`, `DescribeBlueGreenDeployments`, `DeleteBlueGreenDeployment`, and those listed below                                                                                     |
| `RDSBranch`                  | `CreateBranch`, `DescribeBranches`, `DeleteBranch`                                                                                                                                                   |
| `RDSDBSnapshot`              | `CreateDBSnapshot`, `CopyDBSnapshot`, `DescribeDBSnapshots`, `DescribeDBSnapshotAttributes`, `ModifyDBSnapshotAttribute`, `DeleteDBSnapshot`                                                         |
| `RDSDBClusterSnapshot`       | `CreateDBClusterSnapshot`, `CopyDBClusterSnapshot`, `DescribeDBClusterSnapshots`, `DescribeDBClusterSnapshotAttributes`, `ModifyDBClusterSnapshotAttribute`, `DeleteDBClusterSnapshot`               |
| `RDSEventSubscription`       | `CreateEventSubscription`, `DescribeEventSubscriptions`, `ModifyEventSubscription`, `DeleteEventSubscription`                                                                                        |

A database needs more permissions for some of its settings:

- **`ManageMasterUserPassword`** needs `kms:DescribeKey`, `secretsmanager:CreateSecret` and `secretsmanager:TagResource`. Your own KMS key also needs `kms:Decrypt`, `kms:GenerateDataKey` and `kms:CreateGrant`.
- **`KmsKeyId`** needs `kms:CreateGrant` and `kms:DescribeKey`.
- **`MonitoringRoleArn`** needs `iam:PassRole`.
- **The first database of an account** needs `iam:CreateServiceLinkedRole`.

AWS creates and deletes databases for a blue/green deployment with your permissions:

- **For RDS**, allow `CreateDBInstanceReadReplica`, `DeleteDBInstance` and `PromoteReadReplica`.
- **For Aurora**, allow `CreateDBCluster`, `CreateDBInstance`, `CreateDBClusterEndpoint`, `DeleteDBCluster`, `DeleteDBInstance`, `DeleteDBClusterEndpoint` and `PromoteReadReplicaDBCluster`. A global database also needs `CreateGlobalCluster`, `DeleteGlobalCluster` and `RemoveFromGlobalCluster`.
- **For both**, allow `AddTagsToResource` and `iam:PassRole`.
