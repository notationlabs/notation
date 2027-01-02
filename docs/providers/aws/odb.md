# Oracle Database@AWS

Oracle Database@AWS runs Oracle databases on Exadata hardware in AWS data centers. These resources manage Autonomous Databases and their backups, and the hardware, clusters and storage vaults that databases can use.

> **These resources are Untested.** They only follow AWS's documentation. Try them on a stage without production data first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) one of them, even with `--override-loss-protection`. You can still destroy them.

| Class | Manages | Status |
| :--- | :--- | :--- |
| [`OdbAutonomousDatabase`](#autonomous-database) | A database that Oracle operates | **Untested** |
| [`OdbAutonomousDatabaseBackup`](#backup) | A long-term backup of an Autonomous Database | **Untested** |
| [`OdbCloudExadataInfrastructure`](#exadata-infrastructure) | Database and storage servers of your own | **Untested** |
| [`OdbCloudAutonomousVmCluster`](#autonomous-vm-cluster) | Virtual machines for Autonomous Databases on your servers | **Untested** |
| [`OdbExascaleDbStorageVault`](#storage-vault) | Storage for Exascale clusters | **Untested** |

Oracle Database@AWS is an [optional service](./overview.md#optional-services), so install its package first:

```sh [Terminal]
@pm.add("@notation/blueprints-aws-odb")
```

Import the classes from the path of the service, `@notation/aws/resources/odb`.

**These resources can be expensive.** Accept an Oracle offer in AWS Marketplace and check its prices before you deploy.

## What the resources have in common

- **Create the ODB network outside Notation**, and pass its ID. Notation has no resource for networks, peering connections, Exadata VM clusters or Exascale VM clusters.
- **Deploy waits until AWS is done.** A cluster can take more than 6 hours, and a change of the hardware can take several hours.
- **Some settings can't change.** Each section names the ones that can. Deploy doesn't notice if a setting that can't change differs from your code.
- **Deploy refuses to remove an optional setting after you set it**, because AWS doesn't document how. Set another value instead.
- **Set every member of an object**, such as `MaintenanceWindow`. If AWS fills in a member that you left out, each deploy plans an update.
- **`Tags` is an object**, such as `{ team: "finance" }`. Deploy removes a tag that isn't in your code.

## Autonomous Database

AWS Secrets Manager holds the password of the `ADMIN` user in this example:

```ts [infra/database.ts]
import { OdbAutonomousDatabase } from "@notation/aws/resources/odb";

export const ledger = new OdbAutonomousDatabase("ledger", {
  config: {
    OdbNetworkId: "odbnet_1234567890",
    DbName: "ledger",
    DisplayName: "ledger",
    DbWorkload: "OLTP",
    ComputeCount: 2,
    DataStorageSizeInGBs: 100,
    LicenseModel: "LICENSE_INCLUDED",
    AdminPasswordSource: "CUSTOMER_MANAGED_AWS_SECRET",
    AdminPasswordSourceConfiguration: {
      customerManagedAwsSecret: {
        secretId:
          "arn:aws:secretsmanager:eu-west-1:123456789012:secret:ledger-admin",
        iamRoleArn: "arn:aws:iam::123456789012:role/read-ledger-admin",
        externalIdType: "tenant_ocid",
      },
    },
  },
});
```

**Destroying the database deletes its data, and you can't undo it.**

### Password

You can set `AdminPassword` instead, which Notation treats as a secret. Each update of another setting, except `Tags`, sends the password again. Deploy doesn't notice if someone changes the password in AWS.

### Settings

You can't change `OdbNetworkId`, `CharacterSet`, `NcharacterSet`, `Source` or `SourceConfiguration`. To make a clone or to restore a backup, set the last two in a new resource. `DbName` must be unique in the account.

Set the storage with only one of `DataStorageSizeInGBs` and `DataStorageSizeInTBs`, and the compute with only one of `ComputeCount` and `CpuCoreCount`. With `ResourcePoolSummary`, leave out the available capacity, because AWS changes it. Each deploy can still plan an update of this setting.

Deploy doesn't notice if someone changes the encryption key or the source of the password in AWS.

### What is left out

- **`transportableTablespace`**, because its URL can contain a secret and Notation can't protect a secret inside an object. Deploy refuses it in the config.
- Settings that AWS only accepts in an update. They are the open mode, the permission level, the long-term backup schedule, the data loss limit of an automatic failover, and the refresh settings of an existing clone. Change them in AWS. AWS doesn't document whether an update by deploy resets them.
- Start, stop, restore and failover. Deploy accepts a stopped database, and doesn't start it.

## Backup

Oracle already makes automatic backups. This makes a backup that stays for a year:

```ts [infra/database.ts]
import { OdbAutonomousDatabaseBackup } from "@notation/aws/resources/odb";

export const yearEnd = new OdbAutonomousDatabaseBackup("ledger:year-end", {
  config: {
    AutonomousDatabaseId: ledger.outputRef("AutonomousDatabaseId"),
    DisplayName: "ledger-2026",
    RetentionPeriodInDays: 365,
  },
});
```

`RetentionPeriodInDays` is from 90 to 3,650. It can change, and so can `Tags`. **Destroying the resource deletes the backup.** After the retention period, AWS removes the backup, and the next deploy makes a new one. Remove the resource from your code before that.

## Exadata infrastructure

```ts [infra/exadata.ts]
import { OdbCloudExadataInfrastructure } from "@notation/aws/resources/odb";

export const exadata = new OdbCloudExadataInfrastructure("exadata", {
  config: {
    DisplayName: "finance",
    Shape: "Exadata.X11M",
    AvailabilityZoneId: "euw1-az1",
    ComputeCount: 2,
    StorageCount: 3,
  },
});
```

Set `AvailabilityZone` or `AvailabilityZoneId`. `DisplayName`, `ComputeCount`, `StorageCount`, `MaintenanceWindow` and `Tags` can change. Deploy doesn't give new storage to the clusters, and doesn't manage Exascale storage on the servers.

AWS refuses to delete the infrastructure while a cluster uses it, also one of another account.

## Autonomous VM cluster

An Autonomous VM cluster runs Autonomous Databases on your own Exadata infrastructure:

```ts [infra/exadata.ts]
import { OdbCloudAutonomousVmCluster } from "@notation/aws/resources/odb";

export const cluster = new OdbCloudAutonomousVmCluster("exadata:cluster", {
  config: {
    CloudExadataInfrastructureId: exadata.outputRef(
      "CloudExadataInfrastructureId",
    ),
    OdbNetworkId: "odbnet_1234567890",
    DisplayName: "finance",
    AutonomousDataStorageSizeInTBs: 5,
    CpuCoreCountPerNode: 40,
    MemoryPerOracleComputeUnitInGBs: 2,
    TotalContainerDatabases: 3,
  },
});
```

The network and the infrastructure must be in the same Availability Zone. `DisplayName`, `Description`, `AutonomousDataStorageSizeInTBs`, `CpuCoreCountPerNode`, `TotalContainerDatabases`, `LicenseModel`, `MaintenanceWindow` and `Tags` can change.

**Destroying a cluster can delete the databases on it.** AWS doesn't document whether it refuses to delete a cluster that still has databases.

Deploy doesn't manage the IAM roles of the cluster.

## Storage vault

A storage vault holds the data of Exascale VM clusters:

```ts [infra/exadata.ts]
import { OdbExascaleDbStorageVault } from "@notation/aws/resources/odb";

export const vault = new OdbExascaleDbStorageVault("vault", {
  config: {
    DisplayName: "finance",
    HighCapacityDatabaseStorageTotalSizeInGBs: 300,
    AvailabilityZoneId: "euw1-az1",
  },
});
```

**The storage can grow but not shrink.** Deploy doesn't notice if its size changes in AWS. With `IsAutoscaleEnabled`, AWS can make the vault larger than in your code, and a later update might then fail. Set `HighCapacityDatabaseStorageTotalSizeInGBs` to the current size first.

To create the vault on your own servers, set `CloudExadataInfrastructureId`. You can't change it, the Availability Zone or `TimeZone`.

AWS refuses to delete a vault while a cluster uses it.

## Permissions

Deploy needs these actions of `odb` for the resources that you declare, and `TagResource`, `UntagResource` and `ListTagsForResource`:

| Resource | Actions |
| :--- | :--- |
| Autonomous Database | `CreateAutonomousDatabase`, `GetAutonomousDatabase`, `UpdateAutonomousDatabase`, `DeleteAutonomousDatabase` |
| Backup | `CreateAutonomousDatabaseBackup`, `GetAutonomousDatabaseBackup`, `UpdateAutonomousDatabaseBackup`, `DeleteAutonomousDatabaseBackup` |
| Exadata infrastructure | `CreateCloudExadataInfrastructure`, `GetCloudExadataInfrastructure`, `UpdateCloudExadataInfrastructure`, `DeleteCloudExadataInfrastructure` |
| Autonomous VM cluster | `CreateCloudAutonomousVmCluster`, `GetCloudAutonomousVmCluster`, `UpdateCloudAutonomousVmCluster`, `DeleteCloudAutonomousVmCluster` |
| Storage vault | `CreateExascaleDbStorageVault`, `GetExascaleDbStorageVault`, `UpdateExascaleDbStorageVault`, `DeleteExascaleDbStorageVault` |

With `AWS_KMS` as `EncryptionKeyProvider`, deploy also needs `iam:PassRole` for the role and `kms:DescribeKey` for the key.
