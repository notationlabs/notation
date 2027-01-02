# Amazon FSx

Amazon FSx runs managed file systems. Notation manages the backups, snapshots, S3 links and S3 access points of a file system that you already have. It can't create the file system or its volumes.

> **These resources are Untested.** They only follow AWS's documentation. Try them on a stage without production traffic first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) one of them, even with `--override-loss-protection`. You can still destroy them.

| Class                                                          | Manages                                              | Status       |
| :------------------------------------------------------------- | :--------------------------------------------------- | :----------- |
| [`FSxBackup`](#backup)                                         | A backup of a file system or an ONTAP volume         | **Untested** |
| [`FSxSnapshot`](#snapshot)                                     | A snapshot of an OpenZFS or ONTAP volume             | **Untested** |
| [`FSxDataRepositoryAssociation`](#data-repository-association) | A link between a Lustre file system and S3           | **Untested** |
| [`FSxS3AccessPointAttachment`](#s3-access-point)               | S3 access to the files of an OpenZFS or ONTAP volume | **Untested** |

Amazon FSx is an [optional service](./overview.md#optional-services), so install its package first:

```sh [Terminal]
@pm.add("@notation/blueprints-aws-fsx")
```

Import the classes from the path of the service, `@notation/aws/resources/fsx`.

`Tags` is an object, such as `{ team: "media" }`. Deploy removes a tag that isn't in your code. An S3 access point has no tags here.

Deploy finds each resource in the full list of its kind, so its role must be allowed to list all of them.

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

## Permissions

Deploy needs these permissions of `fsx`:

| Class                          | Permissions                                                                                                                                   |
| :----------------------------- | :-------------------------------------------------------------------------------------------------------------------------------------------- |
| `FSxBackup`                    | `CreateBackup`, `DescribeBackups`, `DeleteBackup`                                                                                             |
| `FSxSnapshot`                  | `CreateSnapshot`, `DescribeSnapshots`, `UpdateSnapshot`, `DeleteSnapshot`                                                                     |
| `FSxDataRepositoryAssociation` | `CreateDataRepositoryAssociation`, `DescribeDataRepositoryAssociations`, `UpdateDataRepositoryAssociation`, `DeleteDataRepositoryAssociation` |
| `FSxS3AccessPointAttachment`   | `CreateAndAttachS3AccessPoint`, `DescribeS3AccessPointAttachments`, `DetachAndDeleteS3AccessPoint`                                            |

It also needs `fsx:TagResource` and `fsx:UntagResource` for tags. An S3 access point needs S3 permissions to create and delete the access point and to set its policy.
