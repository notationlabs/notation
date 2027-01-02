# Amazon FSx

Amazon FSx runs managed file systems. Notation manages file systems for Windows, Lustre, ONTAP and OpenZFS, their volumes and names, and their backups, snapshots and links to S3.

> **These resources are Untested.** They only follow AWS's documentation. Try them on a stage without production traffic first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) one of them, even with `--override-loss-protection`. You can still destroy them.

| Class                                                          | Manages                                              | Status       |
| :------------------------------------------------------------- | :--------------------------------------------------- | :----------- |
| [`FSxFileSystem`](#file-system)                                | A file system of any of the four types               | **Untested** |
| [`FSxVolume`](#volume)                                         | A volume of an ONTAP or OpenZFS file system          | **Untested** |
| [`FSxFileSystemAlias`](#dns-alias)                             | Another DNS name of a Windows file system            | **Untested** |
| [`FSxBackup`](#backup)                                         | A backup of a file system or an ONTAP volume         | **Untested** |
| [`FSxSnapshot`](#snapshot)                                     | A snapshot of an OpenZFS or ONTAP volume             | **Untested** |
| [`FSxDataRepositoryAssociation`](#data-repository-association) | A link between a Lustre file system and S3           | **Untested** |
| [`FSxS3AccessPointAttachment`](#s3-access-point)               | S3 access to the files of an OpenZFS or ONTAP volume | **Untested** |
| [`FSxStorageVirtualMachine`](#storage-virtual-machine)         | A file server inside an ONTAP file system            | **Untested** |
| [`FSxSnapshotPolicy`](#snapshot-policy)                        | When ONTAP takes snapshots                           | **Untested** |
| [`FSxSnapmirrorPolicy`](#snapmirror-policy)                    | How ONTAP replicates a volume                        | **Untested** |
| [`FSxClusterPeer`](#peers)                                     | A connection to another ONTAP cluster                | **Untested** |
| [`FSxStorageVirtualMachinePeer`](#peers)                       | A connection to another storage virtual machine      | **Untested** |

Amazon FSx is an [optional service](./overview.md#optional-services), so install its package first:

```sh [Terminal]
@pm.add("@notation/blueprints-aws-fsx")
```

Import the classes from the path of the service, `@notation/aws/resources/fsx`.

`Tags` is an object, such as `{ team: "media" }`. Deploy removes a tag that isn't in your code. An S3 access point has no tags here.

Deploy finds each resource in the full list of its kind, so its role must be allowed to list all of them. Only file systems and volumes are read by their ID.

## File system

This file system for OpenZFS starts with 64 GiB:

```ts [infra/files.ts]
import { FSxFileSystem } from "@notation/aws/resources/fsx";

export const files = new FSxFileSystem("files", {
  config: {
    FileSystemType: "OPENZFS",
    SubnetIds: ["subnet-0123456789abcdef0"],
    StorageCapacity: 64,
    OpenZFSConfiguration: {
      DeploymentType: "SINGLE_AZ_1",
      ThroughputCapacity: 64,
    },
    SkipFinalBackup: false, // <- keep a backup when it is deleted
  },
});
```

**AWS charges for the storage and the throughput of a file system by the hour, also while nobody uses it.** A create can take an hour, and deploy waits for it.

The settings of each type go in `WindowsConfiguration`, `LustreConfiguration`, `OntapConfiguration` or `OpenZFSConfiguration`. With `BackupId`, a Windows, Lustre or OpenZFS file system starts with the files of a backup. For ONTAP, restore a [volume](#volume).

### Deleting a file system

**Destroy deletes the files, the automatic backups and the snapshots.** What is left depends on `SkipFinalBackup`, which is required:

| `SkipFinalBackup` | Windows, Lustre and OpenZFS                                       | ONTAP                                                      |
| :---------------- | :---------------------------------------------------------------- | :--------------------------------------------------------- |
| `false`           | AWS makes a last backup first. You pay for it until you delete it | Refused, because AWS can't make one                        |
| `true`            | The files are lost, unless you have a backup of your own          | The files are lost, unless you have backups of the volumes |

AWS can't make a last backup of a Lustre file system that is linked to S3, or of a scratch one. Export the files that you need, and set `SkipFinalBackup` to `true`. An [`FSxBackup`](#backup) stays when its file system is deleted.

Destroy uses the value of the last deploy, so deploy a new value before you destroy. It refuses a file system that still has volumes, other than the root volumes that AWS makes, and never deletes those volumes itself.

### Changing a file system

Deploy refuses every change that could cost files:

- **The storage can only grow.** AWS can shrink some types, but a mistake could cost files.
- `FileSystemType`, `SubnetIds`, `SecurityGroupIds`, `KmsKeyId` and `BackupId` can't change, and neither can most settings that say how the file system is built, such as `DeploymentType`. Make another file system and copy the files.
- A setting can't be removed again, because AWS doesn't document what an update without it does. Set the value that you want.
- This also applies inside an object. So `DiskIopsConfiguration` and `MetadataConfiguration` can't go from `USER_PROVISIONED` with `Iops` back to `AUTOMATIC`, and `ReadCacheConfiguration` can't drop its `SizeGiB` for another `SizingMode`.
- **A lower `AutomaticBackupRetentionDays` can delete automatic backups that exist**, and `0` turns automatic backups off. Deploy refuses a lower value unless you also set `DeleteOlderBackups: true`. It also refuses if someone made the time longer in AWS, so then change your code to the longer time. Remove `DeleteOlderBackups` again after the deploy.

Deploy waits until AWS has made the change, and stops with an error if AWS reports that it failed. AWS can move the data to new disks for hours after that, and accepts no other change of the storage for 6 hours.

Deploy compares only the settings that your code has, because AWS fills in the others.

Deploy stops with an error if AWS reports that a file system is misconfigured, for example because it can't reach your directory. Deploy can't repair it, not even with a new `ActiveDirectoryPassword`. Fix it in AWS, then deploy again. Don't delete it, because it can hold files.

If a deploy stops while it creates a file system, look for an extra one in AWS before you deploy again. AWS has no way for deploy to find it.

### Passwords

A password takes a credential of a [credential source](../../core/secrets.md#external-sources). Deploy refuses a plain string, because it would end up in the state:

```ts [infra/files.ts]
import { sources } from "@notation/std/resources";

const password = new sources.Env("files-password", {
  config: { key: "FILES_PASSWORD", version: "1" }, // <- raise it for a new password
});

export const shares = new FSxFileSystem("shares", {
  config: {
    FileSystemType: "WINDOWS",
    SubnetIds: ["subnet-0123456789abcdef0"],
    StorageCapacity: 32,
    WindowsConfiguration: {
      ThroughputCapacity: 32,
      SelfManagedActiveDirectoryConfiguration: {
        DomainName: "corp.example.com",
        UserName: "fsx-service",
        DnsIps: ["10.0.0.10"],
      },
    },
    ActiveDirectoryPassword: password.credentials.value,
    SkipFinalBackup: false,
  },
});
```

- `ActiveDirectoryPassword` is the password of `UserName` in your own directory. In place of both, `DomainJoinServiceAccountSecret` takes the ARN of a secret in Secrets Manager. A new `UserName` needs a new password in the same deploy. For a directory of AWS, set `ActiveDirectoryId`.
- `FsxAdminPassword` is the password of the user `fsxadmin` of an ONTAP file system.

AWS never returns a password, so deploy doesn't notice a change outside Notation. A password can't be removed from your code again. The object for your directory has no `Password`, because state keeps the object as plain text.

### What is left out

- `Aliases` of a Windows file system. Use [`FSxFileSystemAlias`](#dns-alias).
- Tags for the last backup, and the options that delete volumes together with a file system.
- Changes of the settings of an OpenZFS root volume. `RootVolumeConfiguration` applies only when deploy creates the file system.
- Changes of the security groups. Change them on the network interfaces with EC2.

The outputs are `FileSystemId`, `ResourceARN`, `VpcId` and `DNSName`, and also `MountName` for Lustre, `RootVolumeId` for OpenZFS and `Endpoints` for ONTAP.

## Volume

This volume of the file system from above holds at most 10 GiB:

```ts [infra/files.ts]
import { FSxVolume } from "@notation/aws/resources/fsx";

export const orders = new FSxVolume("files:orders", {
  config: {
    VolumeType: "OPENZFS",
    Name: "orders",
    OpenZFSConfiguration: {
      ParentVolumeId: "fsvol-0123456789abcdef0", // <- RootVolumeId of the file system
      StorageCapacityQuotaGiB: 10,
    },
    SkipFinalBackup: true, // <- AWS can't back up a single OpenZFS volume
  },
});
```

An ONTAP volume takes `OntapConfiguration` with a `StorageVirtualMachineId`, and can start from a `BackupId`.

**Destroy deletes the files and the snapshots of the volume.** `SkipFinalBackup` is required:

- For ONTAP, `false` makes a last backup first, which you pay for until you delete it.
- For OpenZFS, only `true` works, so the files are lost. Make a backup of the file system first if you need them. Destroy refuses a volume that still has a snapshot or a volume below it.
- Destroy uses the value of the last deploy.
- AWS refuses to delete a volume with SnapLock while it retains files. Deploy never bypasses this.

Changes follow the rules of a [file system](#changing-a-file-system), with these limits:

- `SizeInBytes` of an ONTAP volume can only grow. `StorageCapacityQuotaGiB` of an OpenZFS volume is a limit and not a size, so it can go down.
- `TieringPolicy` can't drop its `CoolingPeriod`, also not for a `Name` that doesn't use one. If someone else set a `CoolingPeriod`, a new `Name` might reset it.
- Deploy keeps the SnapLock settings that someone else turned on, except `PrivilegedDelete`. An update of `SnaplockConfiguration` might reset that one.
- `VolumeType`, `BackupId`, the SVM, the parent volume, the snapshot or volume that it was copied from, and the `SnaplockType` can't change.
- A quota in `UserAndGroupQuotas` can change, but can't be removed from your code. Deploy ignores quotas that only AWS has.
- A new `JunctionPath`, `NfsExports` or `ReadOnly` can cut off the clients that use the volume.

`SizeInMegabytes` is left out, so use `SizeInBytes`. Splitting a clone from its parent is left out too. The outputs are `VolumeId`, `ResourceARN`, `FileSystemId` and `VolumePath` for OpenZFS.

## DNS alias

An alias lets Windows clients keep an old server name when the files move to FSx:

```ts [infra/files.ts]
import { FSxFileSystemAlias } from "@notation/aws/resources/fsx";

new FSxFileSystemAlias("files:old-name", {
  config: {
    FileSystemId: shares.outputRef("FileSystemId"),
    Name: "files.corp.example.com",
  },
});
```

Clients also need a DNS record for the name, and its service principal names in Active Directory. Make both outside Notation.

Write the name in lowercase. Neither parameter can change. Create fails if the file system already has the name, and deploy never takes it over. **Destroy removes the name, so clients that use it lose access.** The files stay.

## Backup

```ts [infra/files.ts]
import { FSxBackup } from "@notation/aws/resources/fsx";

export const beforeMigration = new FSxBackup("files:before-migration", {
  config: { FileSystemId: "fs-0123456789abcdef0" },
});
```

Use `FileSystemId` for a Windows, Lustre or OpenZFS file system, and `VolumeId` for an ONTAP volume. Neither can change. Notation makes one backup and keeps it, but doesn't make backups on a schedule. It can't copy a backup from another region.

**Destroy deletes the backup and its data.** AWS refuses to delete a backup that is being copied or restored.

## Snapshot

```ts [infra/files.ts]
import { FSxSnapshot } from "@notation/aws/resources/fsx";

export const release = new FSxSnapshot("files:release", {
  config: { Name: "release-1", VolumeId: "fsvol-0123456789abcdef0" },
});
```

`Name` can change, and `VolumeId` can't. For an ONTAP volume, `OntapConfiguration` takes a `SnapmirrorLabel`, an `ExpiryTime` and a `SnaplockExpiryTime`. Deploy refuses to remove `OntapConfiguration` once it is set.

**Destroy deletes the snapshot and its data.** AWS refuses to delete an ONTAP snapshot before its `ExpiryTime` or `SnaplockExpiryTime`, so destroy fails until then.

## Data repository association

This link imports new objects from a bucket to the directory `/images` of a Lustre file system:

```ts [infra/files.ts]
import { FSxDataRepositoryAssociation } from "@notation/aws/resources/fsx";

export const images = new FSxDataRepositoryAssociation("files:images", {
  config: {
    FileSystemId: "fs-0123456789abcdef0",
    FileSystemPath: "/images/",
    DataRepositoryPath: "s3://shop-images/originals/",
    S3: {
      AutoImportPolicy: { Events: ["NEW", "CHANGED"] },
      AutoExportPolicy: { Events: [] },
    },
  },
});
```

`S3` and `ImportedFileChunkSize`, in MiB, can change. The chunk size is 1,024 by default. To stop an import or export, set its `Events` to `[]` instead of removing it. Deploy refuses to remove `S3`. The other parameters can't change.

`BatchImportMetaDataOnCreate` imports the metadata of the existing objects once, when deploy creates the link.

Destroy removes the link. It leaves the files in the file system and the objects in the bucket.

## S3 access point

This access point lets programs read the files of an OpenZFS volume through the S3 API, as the user with the ID 1000:

```ts [infra/files.ts]
import { FSxS3AccessPointAttachment } from "@notation/aws/resources/fsx";

export const reports = new FSxS3AccessPointAttachment("files:reports", {
  config: {
    Name: "reports",
    Type: "OPENZFS",
    OpenZFSConfiguration: {
      VolumeId: "fsvol-0123456789abcdef0",
      FileSystemIdentity: {
        Type: "POSIX",
        PosixUser: { Uid: 1000, Gid: 1000 },
      },
    },
  },
});
```

For an ONTAP volume, set `Type` to `"ONTAP"` and use `OntapConfiguration`. `S3AccessPoint` can limit access to a VPC with `VpcConfiguration`, and set a first `Policy` as a JSON string.

Nothing can change after the create, and deploy doesn't notice a change of the policy outside Notation. Deploy refuses a name that already exists.

**Destroy deletes the access point, its alias and its policy**, so programs that use them lose access. The files stay in the volume.

## Storage virtual machine

A storage virtual machine (SVM) gives the volumes of an ONTAP file system their own endpoints and administrator:

```ts [infra/files.ts]
import { FSxStorageVirtualMachine } from "@notation/aws/resources/fsx";

export const media = new FSxStorageVirtualMachine("files:media", {
  config: {
    FileSystemId: "fs-0123456789abcdef0",
    Name: "media",
    RootVolumeSecurityStyle: "UNIX",
  },
});
```

`SvmAdminPassword` and `ActiveDirectoryConfiguration` can change. Deploy refuses to remove them once they are set. AWS never returns the password, so deploy doesn't notice a change outside Notation.

**The resource has no `Password` for Active Directory**, because the state would hold it as plain text. Put the user name and password of the service account in a Secrets Manager secret, and set `DomainJoinServiceAccountSecret` to its ARN.

**Destroy deletes the SVM with its root volume and endpoints.** Delete its other volumes first.

## Snapshot policy

This policy keeps the last 7 daily snapshots of each volume that uses it:

```ts [infra/files.ts]
import { FSxSnapshotPolicy } from "@notation/aws/resources/fsx";

export const daily = new FSxSnapshotPolicy("files:daily", {
  config: {
    StorageVirtualMachineId: media.outputRef("StorageVirtualMachineId"),
    Name: "daily",
    Enabled: true,
    Schedules: [{ Name: "daily", Count: 7 }],
  },
});
```

Set either `StorageVirtualMachineId` or `FileSystemId`. `Name` in `Schedules` is a schedule of ONTAP. Only `Enabled` and `Tags` can change.

## SnapMirror policy

A SnapMirror policy says when ONTAP copies data to another volume, and how many snapshots it keeps there:

```ts [infra/files.ts]
import { FSxSnapmirrorPolicy } from "@notation/aws/resources/fsx";

export const offsite = new FSxSnapmirrorPolicy("files:offsite", {
  config: {
    StorageVirtualMachineId: media.outputRef("StorageVirtualMachineId"),
    Name: "offsite",
    SnapshotCopyMode: "COPY_ALL_SOURCE_SNAPSHOTS",
    TransferSchedule: "daily",
    NetworkCompressionEnabled: true,
  },
});
```

Set either `StorageVirtualMachineId` or `FileSystemId`. These two, `Name` and `SnapshotCopyMode` can't change. Deploy refuses to remove another setting once it is set.

## Peers

Replication needs a connection between the two clusters, and then between the two SVMs:

```ts [infra/files.ts]
import {
  FSxClusterPeer,
  FSxStorageVirtualMachinePeer,
} from "@notation/aws/resources/fsx";

export const backupCluster = new FSxClusterPeer("files:backup-cluster", {
  config: {
    FileSystemId: "fs-0123456789abcdef0",
    PeerAddresses: ["10.1.0.10", "10.1.0.11"],
    PassphraseSecretArn:
      "arn:aws:secretsmanager:eu-west-1:123456789012:secret:peering-AbCdEf",
    PeerClusterName: "backup",
    AllowedSvmMode: "ALL",
  },
});

export const backupSvm = new FSxStorageVirtualMachinePeer("files:backup-svm", {
  config: {
    StorageVirtualMachineId: media.outputRef("StorageVirtualMachineId"),
    PeerSvmName: "media-backup",
    PeerClusterName: "backup",
    Applications: ["SNAPMIRROR"],
  },
});
```

The secret holds the passphrase, and the other cluster must use the same one. Only `PeerAddresses`, `PeerClusterName` and `Tags` of a cluster peer can change, and only `Applications`, `PeerSvmAlias` and `Tags` of an SVM peer.

Deploy waits until AWS has created the SVM peer, but not until the other side accepts it. The resource doesn't manage `State`, so accept or suspend the peer outside Notation.

**Destroy removes the connection**, so replication that uses it stops.

## Permissions

Deploy needs these permissions of `fsx`:

| Class                          | Permissions                                                                                                                                   |
| :----------------------------- | :-------------------------------------------------------------------------------------------------------------------------------------------- |
| `FSxFileSystem`                | `CreateFileSystem`, `CreateFileSystemFromBackup`, `DescribeFileSystems`, `UpdateFileSystem`, `DeleteFileSystem`, `DescribeVolumes`            |
| `FSxVolume`                    | `CreateVolume`, `CreateVolumeFromBackup`, `DescribeVolumes`, `UpdateVolume`, `DeleteVolume`, `DescribeSnapshots`                              |
| `FSxFileSystemAlias`           | `AssociateFileSystemAliases`, `DescribeFileSystemAliases`, `DisassociateFileSystemAliases`                                                    |
| `FSxBackup`                    | `CreateBackup`, `DescribeBackups`, `DeleteBackup`                                                                                             |
| `FSxSnapshot`                  | `CreateSnapshot`, `DescribeSnapshots`, `UpdateSnapshot`, `DeleteSnapshot`                                                                     |
| `FSxDataRepositoryAssociation` | `CreateDataRepositoryAssociation`, `DescribeDataRepositoryAssociations`, `UpdateDataRepositoryAssociation`, `DeleteDataRepositoryAssociation` |
| `FSxS3AccessPointAttachment`   | `CreateAndAttachS3AccessPoint`, `DescribeS3AccessPointAttachments`, `DetachAndDeleteS3AccessPoint`                                            |
| `FSxStorageVirtualMachine`     | `CreateStorageVirtualMachine`, `DescribeStorageVirtualMachines`, `UpdateStorageVirtualMachine`, `DeleteStorageVirtualMachine`                 |
| `FSxSnapshotPolicy`            | `CreateSnapshotPolicy`, `DescribeSnapshotPolicies`, `UpdateSnapshotPolicy`, `DeleteSnapshotPolicy`                                            |
| `FSxSnapmirrorPolicy`          | `CreateSnapmirrorPolicy`, `DescribeSnapmirrorPolicies`, `UpdateSnapmirrorPolicy`, `DeleteSnapmirrorPolicy`                                    |
| `FSxClusterPeer`               | `CreateClusterPeer`, `DescribeClusterPeers`, `UpdateClusterPeer`, `DeleteClusterPeer`                                                         |
| `FSxStorageVirtualMachinePeer` | `CreateStorageVirtualMachinePeer`, `DescribeStorageVirtualMachinePeers`, `UpdateStorageVirtualMachinePeer`, `DeleteStorageVirtualMachinePeer` |

It also needs `fsx:TagResource` and `fsx:UntagResource` for tags, and `fsx:CreateBackup` for a last backup. A file system needs the EC2 permissions for its network interfaces, and `iam:CreateServiceLinkedRole` for the first one of an account. An S3 access point needs S3 permissions to create and delete the access point and to set its policy.
