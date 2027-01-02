# AWS EFS

Amazon EFS stores files that many servers, containers and Lambda functions can use at the same time over NFS. Notation manages the file system, the ways to reach it, its access rules, storage and backups, and its copy in another place.

| Class                                         | Manages                                            | Status       |
| :-------------------------------------------- | :------------------------------------------------- | :----------- |
| [`EFSFileSystem`](#file-system)               | The file system with its throughput and tags       |              |
| [`EFSAccessPoint`](#access-point)             | An entry to a directory, with a fixed user         |              |
| [`EFSMountTarget`](#mount-target)             | The network address of the file system in a subnet | **Untested** |
| [`EFSReplicationConfiguration`](#replication) | A continuous copy to another file system           | **Untested** |
| [`EFSFileSystemPolicy`](#file-system-policy)  | Who can use the file system                        | **Untested** |
| [`EFSLifecycleConfiguration`](#lifecycle)     | When files move to cheaper storage                 | **Untested** |
| [`EFSBackupPolicy`](#automatic-backups)       | Automatic backups of a file system that exists     | **Untested** |

> **Untested resources only follow AWS's documentation.** Try them on a stage without production data first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) them, even with `--override-loss-protection`. You can still destroy them.

EFS is an [optional service](./overview.md#optional-services), so install its package first:

```sh [Terminal]
@pm.add("@notation/blueprints-aws-efs")
```

## File system

Import the classes from the path of the service, `@notation/aws/resources/efs`:

```ts [infra/files.ts]
import { deployment } from "@notation/core";
import { EFSFileSystem } from "@notation/aws/resources/efs";

const { app, stage } = deployment();

export const files = new EFSFileSystem("files", {
  config: {
    CreationToken: `${app}--${stage}--files`,
    Encrypted: true,
    ThroughputMode: "elastic",
    Tags: { Name: `${app}--${stage}--files` },
  },
});
```

| Parameter                      | Description                                                                                                             |
| :----------------------------- | :---------------------------------------------------------------------------------------------------------------------- |
| `CreationToken`                | Required. A text of your choice. EFS refuses a second file system with the same token, so deploy can't create one twice |
| `Encrypted`                    | Whether EFS encrypts the files at rest                                                                                  |
| `KmsKeyId`                     | The KMS key for `Encrypted: true`. Without it, EFS uses its own key                                                     |
| `PerformanceMode`              | `"generalPurpose"` or `"maxIO"`. Defaults to `"generalPurpose"`                                                         |
| `AvailabilityZoneName`         | Keeps the files in this Availability Zone only (One Zone). Without it, the file system is Regional                      |
| `Backup`                       | Whether AWS Backup makes automatic backups. AWS turns them on for One Zone and off for Regional file systems            |
| `ThroughputMode`               | `"bursting"`, `"provisioned"` or `"elastic"`. Defaults to `"bursting"`                                                  |
| `ProvisionedThroughputInMibps` | Required with `"provisioned"`. At least 1                                                                               |
| `Tags`                         | The tags as an object. Deploy removes a tag that isn't in your code                                                     |

The outputs are `FileSystemId` and `FileSystemArn`.

Only the throughput and the tags can change. After you switch to `"provisioned"` or raise its throughput, EFS refuses to lower it or to change the mode for 24 hours.

**A replacement of the file system would delete all its files.** Deploy refuses a change of `Encrypted`, `KmsKeyId`, `PerformanceMode` or `AvailabilityZoneName`, unless you [approve the loss](../../core/reconciliation.md#loss-protection). It always refuses a change of `CreationToken` or `Backup`. To change the backups later, leave `Backup` as it is and change the backup policy in AWS, or start with [`EFSBackupPolicy`](#automatic-backups) instead of `Backup`.

Deploy doesn't manage the replication overwrite protection.

### Delete a file system

**If you destroy the file system, all its files are lost.** [`notation destroy`](../../cli/destroy.md) lists this loss before you approve it. EFS refuses to delete a file system that has mount targets or a replication, even if they were created outside Notation.

## Access point

An access point shows a directory of the file system as the root, and does all file operations as a fixed user:

```ts [infra/files.ts]
import { EFSAccessPoint } from "@notation/aws/resources/efs";

export const uploads = new EFSAccessPoint("uploads", {
  config: {
    ClientToken: `${app}--${stage}--uploads`,
    FileSystemId: files.outputRef("FileSystemId"),
    PosixUser: { Uid: 1000, Gid: 1000 },
    RootDirectory: {
      Path: "/uploads",
      CreationInfo: { OwnerUid: 1000, OwnerGid: 1000, Permissions: "750" },
    },
    Tags: { Name: "uploads" },
  },
});
```

EFS creates `/uploads` when the first client connects. Without `CreationInfo`, clients can't mount a directory that doesn't exist. If it exists, EFS keeps its owner and permissions.

`ClientToken` and `FileSystemId` are required. The outputs are `AccessPointId` and `AccessPointArn`.

Only `Tags` can change. Deploy refuses other changes, because clients use the ID of the access point. To replace it anyway, pass both `--replace` and `--override-loss-protection` with its ID in Notation. Deploy then deletes the access point and creates another with a new ID. The files stay, but new clients can't connect until the new access point exists.

## Mount target

Clients in a VPC connect to the file system through a mount target in their Availability Zone:

```ts [infra/files.ts]
import { EFSMountTarget } from "@notation/aws/resources/efs";

export const mountA = new EFSMountTarget("files:a", {
  config: {
    FileSystemId: files.outputRef("FileSystemId"),
    SubnetId: "subnet-0123456789abcdef0",
    SecurityGroups: ["sg-0123456789abcdef0"],
  },
});
```

Declare a mount target for each Availability Zone that has clients. EFS allows only one in each zone, and all of them must be in the same VPC. The security group must let the clients in on TCP port 2049.

Only `SecurityGroups` can change. It is required, because EFS would use the default group of the VPC without it. **Deploy can't see whether someone changed the groups outside your code.**

`IpAddressType` is `"IPV4_ONLY"`, `"IPV6_ONLY"` or `"DUAL_STACK"`. Set `IpAddress` or `Ipv6Address` to choose the address.

**When you remove a mount target, EFS cuts off the clients that use it.** The files stay.

## Replication

A replication keeps copying the files to a second file system. This one creates a new file system in another region:

```ts [infra/files.ts]
import { EFSReplicationConfiguration } from "@notation/aws/resources/efs";

export const copy = new EFSReplicationConfiguration("files:copy", {
  config: {
    SourceFileSystemId: files.outputRef("FileSystemId"),
    Destinations: [{ Region: "eu-west-1" }],
  },
});
```

A replication has one destination:

| To copy to                 | Set                                                                            |
| :------------------------- | :----------------------------------------------------------------------------- |
| A new Regional file system | `Region`, and optionally `KmsKeyId`                                            |
| A new One Zone file system | `AvailabilityZoneName`, and optionally `KmsKeyId`                              |
| A file system that exists  | `FileSystemId`, after you turn off its replication overwrite protection in AWS |
| Another account            | The ARN in `FileSystemId`, and a role for EFS in `RoleArn`                     |

The destination is read-only while the replication exists. **Everything in a destination that you choose by `FileSystemId` is overwritten.**

Deploy doesn't wait for the first copy, and doesn't notice if a replication fails. Check its status in AWS.

**Notation doesn't manage a file system that the replication creates.** When you remove the replication, this file system stays, becomes writable and keeps costing money. Delete it in AWS if you don't need it.

To switch to the copy after a failure of the source, remove the replication from your code. If you only delete it in AWS, the next deploy creates it again.

## File system policy

`EFSFileSystemPolicy` is **Untested**, and deploy never replaces it. Without a policy, every client that reaches a mount target can use the files. This policy lets only one role read and write, and only over an encrypted connection:

```ts [infra/files.ts]
import { EFSFileSystemPolicy } from "@notation/aws/resources/efs";

export const policy = new EFSFileSystemPolicy("files:policy", {
  config: {
    FileSystemId: files.outputRef("FileSystemId"),
    Policy: {
      Version: "2012-10-17",
      Statement: [
        {
          Effect: "Allow",
          Principal: { AWS: "arn:aws:iam::123456789012:role/shop-web" },
          Action: [
            "elasticfilesystem:ClientMount",
            "elasticfilesystem:ClientWrite",
          ],
          Resource: files.outputRef("FileSystemArn"),
          Condition: { Bool: { "aws:SecureTransport": "true" } },
        },
      ],
    },
  },
});
```

`Policy` is the whole policy as an object, of at most 20,000 characters. Each statement needs a `Resource`. EFS refuses a policy that would stop the identity that deploys from changing it again, and deploy doesn't turn this check off.

**When you remove the policy, the default applies again, and every client that reaches a mount target can use the files.**

## Lifecycle

`EFSLifecycleConfiguration` is **Untested**, and deploy never replaces it. It moves files that nobody uses to cheaper storage, where each read costs extra:

```ts [infra/files.ts]
import { EFSLifecycleConfiguration } from "@notation/aws/resources/efs";

export const lifecycle = new EFSLifecycleConfiguration("files:lifecycle", {
  config: {
    FileSystemId: files.outputRef("FileSystemId"),
    LifecyclePolicies: [
      { TransitionToIA: "AFTER_30_DAYS" },
      { TransitionToArchive: "AFTER_90_DAYS" },
      { TransitionToPrimaryStorageClass: "AFTER_1_ACCESS" },
    ],
  },
});
```

`LifecyclePolicies` is the complete list, with each transition in its own object. `TransitionToIA` moves files to Infrequent Access, `TransitionToArchive` to Archive, and `TransitionToPrimaryStorageClass` moves them back when someone reads them. Archive must come later than Infrequent Access, and needs the throughput mode `"elastic"` and the performance mode `"generalPurpose"`.

When you remove the resource, EFS stops moving files. No file is lost, but files that it moved may stay in the cheaper storage.

## Automatic backups

`EFSBackupPolicy` is **Untested**, and deploy never replaces it. It turns the daily backups by AWS Backup on or off for a file system that exists:

```ts [infra/files.ts]
import { EFSBackupPolicy } from "@notation/aws/resources/efs";

export const backups = new EFSBackupPolicy("files:backups", {
  config: {
    FileSystemId: files.outputRef("FileSystemId"),
    Status: "ENABLED", // <- or "DISABLED"
  },
});
```

**Use either this resource or the `Backup` parameter of the file system.** If the backups are already on, deploy refuses to create this resource, because a later destroy would turn them off. AWS turns them on by itself for a One Zone file system without `Backup: false`.

**When you remove the resource, deploy turns off the backups**, unless its `Status` is `"DISABLED"`. Notation doesn't know whether AWS keeps the backups that exist, so check them in AWS Backup.

## Settings that already exist

A file system has one policy, one lifecycle configuration and one backup policy. Deploy refuses to create a resource for one that is already set. EFS has no protected write, though, so **deploy overwrites a setting that someone else makes at the same moment**.

To move a setting to another file system, declare a new resource for it.

## Unfinished creates

Deploy never takes over an EFS resource that exists. If a deploy stops while it creates one, check in AWS whether it was created, and delete it only if that deploy created it. Then run the command again (see [Recovery](../../core/recovery.md#unfinished-creates)).

## AWS permissions

The identity that deploys needs these actions. All names without a prefix are of `elasticfilesystem`:

| Used for                      | Actions                                                                                                                                                                                                                                                  |
| :---------------------------- | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `EFSFileSystem`               | `CreateFileSystem`, `DescribeFileSystems`, `UpdateFileSystem`, `DeleteFileSystem`                                                                                                                                                                        |
| `EFSAccessPoint`              | `CreateAccessPoint`, `DescribeAccessPoints`, `DeleteAccessPoint`                                                                                                                                                                                         |
| `Tags` of these two           | `TagResource`, `UntagResource`                                                                                                                                                                                                                           |
| `EFSMountTarget`              | `CreateMountTarget`, `DescribeMountTargets`, `ModifyMountTargetSecurityGroups`, `DeleteMountTarget`, and of `ec2`: `DescribeSubnets`, `DescribeNetworkInterfaces`, `CreateNetworkInterface`, `ModifyNetworkInterfaceAttribute`, `DeleteNetworkInterface` |
| `EFSReplicationConfiguration` | `CreateReplicationConfiguration`, `DescribeReplicationConfigurations`, `DeleteReplicationConfiguration`, and `iam:PassRole` for a `RoleArn`                                                                                                              |
| `EFSFileSystemPolicy`         | `PutFileSystemPolicy`, `DescribeFileSystemPolicy`, `DeleteFileSystemPolicy`                                                                                                                                                                              |
| `EFSLifecycleConfiguration`   | `PutLifecycleConfiguration`, `DescribeLifecycleConfiguration`                                                                                                                                                                                            |
| `EFSBackupPolicy`             | `PutBackupPolicy`, `DescribeBackupPolicy`                                                                                                                                                                                                                |
