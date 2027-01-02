# Amazon Timestream for InfluxDB

Amazon Timestream for InfluxDB runs InfluxDB databases for time series. Notation manages single instances, clusters and backups.

> **These resources are Untested.** They only follow AWS's documentation. Try them on a stage without production traffic first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) one of them, even with `--override-loss-protection`. You can still destroy them.

| Class                                       | Manages                                 | Status       |
| :------------------------------------------ | :-------------------------------------- | :----------- |
| [`TimestreamInfluxDBDbInstance`](#instance) | A single InfluxDB database              | **Untested** |
| [`TimestreamInfluxDBDbCluster`](#cluster)   | An InfluxDB database with several nodes | **Untested** |
| [`TimestreamInfluxDBDbBackup`](#backup)     | A backup of an instance or a cluster    | **Untested** |

Timestream for InfluxDB is an [optional service](./overview.md#optional-services), so install its package first:

```sh [Terminal]
@pm.add("@notation/blueprints-aws-timestream-influxdb")
```

Import the classes from the path of the service, `@notation/aws/resources/timestream-influxdb`.

`Tags` is an object, such as `{ team: "sensors" }`. Deploy removes a tag that isn't in your code.

## Instance

```ts [infra/sensors.ts]
import { TimestreamInfluxDBDbInstance } from "@notation/aws/resources/timestream-influxdb";

export const sensors = new TimestreamInfluxDBDbInstance("sensors", {
  config: {
    DbInstanceName: "sensors",
    DbInstanceType: "db.influx.medium",
    AllocatedStorage: 20,
    Username: "admin",
    Password: process.env.INFLUX_PASSWORD!,
    Organization: "shop",
    Bucket: "readings",
    VpcSubnetIds: ["subnet-0123456789abcdef0"],
    VpcSecurityGroupIds: ["sg-0123456789abcdef0"],
  },
});
```

**Destroy deletes the data and the automated backups.** Backups that you made yourself stay. Create one first if you need the data.

AWS also keeps the first username and password in a Secrets Manager secret. Its ARN is in the output `InfluxAuthParametersSecretArn`, and the address of the database is in `Endpoint`. `Username` and `Password` only apply when deploy creates the database, so change the password in InfluxDB later.

These parameters can change: `DbInstanceType`, `DbStorageType`, `AllocatedStorage`, `DeploymentType`, `DbParameterGroupIdentifier`, `Port`, `LogDeliveryConfiguration`, `MaintenanceSchedule`, `DbBackupConfigurations` and `Tags`. **A change can restart the database.** Storage can only grow. AWS's documentation disagrees on whether the instance type and the storage type can change, so AWS might refuse that.

Apart from `Port` and `Tags`, deploy refuses to remove an optional parameter in that list once it is set. To stop automated backups, set `enabled` to `false` in `DbBackupConfigurations` and keep the entry. To stop the logs to S3, set `enabled` to `false` in `LogDeliveryConfiguration`.

## Cluster

`TimestreamInfluxDBDbCluster` takes a `DbClusterName`, and the same network and login parameters as an instance. Choose its nodes with a parameter group or with `DeploymentConfiguration`:

```ts [infra/sensors.ts]
import { TimestreamInfluxDBDbCluster } from "@notation/aws/resources/timestream-influxdb";

export const factory = new TimestreamInfluxDBDbCluster("factory", {
  config: {
    DbClusterName: "factory",
    DbParameterGroupIdentifier: "abcdefghij",
    VpcSubnetIds: ["subnet-0123456789abcdef0", "subnet-0fedcba9876543210"],
    VpcSecurityGroupIds: ["sg-0123456789abcdef0"],
    DeploymentConfiguration: {
      InfluxDBv3Enterprise: {
        nodeGroups: [
          {
            instanceModes: ["INGEST", "QUERY"],
            instanceType: "db.influx.large",
            count: 2,
          },
          {
            instanceModes: ["COMPACT"],
            instanceType: "db.influx.large",
            count: 1,
          },
        ],
      },
    },
  },
});
```

**Don't set both `DbInstanceType` and `DeploymentConfiguration`.** AWS refuses an update that has both, and deploy sends both even if you change something else.

These parameters can change: `DbInstanceType`, `DeploymentConfiguration`, `DbParameterGroupIdentifier`, `FailoverMode`, `Port`, `LogDeliveryConfiguration`, `MaintenanceSchedule`, `DbBackupConfigurations` and `Tags`. Apart from `Tags`, deploy refuses to remove them once they are set. A parameter group can upgrade InfluxDB 3 from Core to Enterprise, which can't be undone.

Deploy waits until all nodes are available. A private cluster needs a VPC endpoint for S3. Destroy deletes the data and the automated backups.

## Backup

```ts [infra/sensors.ts]
import { TimestreamInfluxDBDbBackup } from "@notation/aws/resources/timestream-influxdb";

export const beforeUpgrade = new TimestreamInfluxDBDbBackup(
  "sensors:before-upgrade",
  {
    config: {
      DbBackupName: "before-upgrade",
      DbResourceId: sensors.outputRef("DbInstanceId"),
      RetentionDays: 90,
    },
  },
);
```

This makes one backup. Writes of the last 15 minutes can be missing from it. Only its tags can change. Notation can't restore it.

**AWS deletes the backup after `RetentionDays`, and the next deploy then makes a new one.** Remove the backup from your code before that if you don't want another. Destroy deletes the backup.

## Permissions

Deploy needs these permissions of `timestream-influxdb`:

| Class                          | Permissions                                                                 |
| :----------------------------- | :-------------------------------------------------------------------------- |
| `TimestreamInfluxDBDbInstance` | `CreateDbInstance`, `GetDbInstance`, `UpdateDbInstance`, `DeleteDbInstance` |
| `TimestreamInfluxDBDbCluster`  | `CreateDbCluster`, `GetDbCluster`, `UpdateDbCluster`, `DeleteDbCluster`     |
| `TimestreamInfluxDBDbBackup`   | `CreateDbBackup`, `GetDbBackup`, `DeleteDbBackup`                           |

Each class also needs `ListTagsForResource`, `TagResource` and `UntagResource`. A database with your own KMS key also needs `kms:CreateGrant` and `kms:DescribeKey`.
