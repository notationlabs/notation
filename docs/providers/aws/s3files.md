# Amazon S3 Files

Amazon S3 Files lets servers use an S3 bucket as a file system. A mount target is the address of that file system in a subnet.

> **This resource is Untested.** It only follows AWS's documentation. Try it on a stage without production traffic first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) it, even with `--override-loss-protection`. You can still destroy it.

| Class                                 | Manages                               | Status       |
| :------------------------------------ | :------------------------------------ | :----------- |
| [`S3FilesMountTarget`](#mount-target) | Access to a file system from a subnet | **Untested** |

S3 Files is an [optional service](./overview.md#optional-services), so install its package first:

```sh [Terminal]
@pm.add("@notation/blueprints-aws-s3files")
```

Import the class from the path of the service, `@notation/aws/resources/s3files`.

## Mount target

Notation doesn't manage the file system, so create it first. This makes it available in one Availability Zone:

```ts [infra/files.ts]
import { S3FilesMountTarget } from "@notation/aws/resources/s3files";

export const zoneA = new S3FilesMountTarget("files:zone-a", {
  config: {
    FileSystemId: "fs-0123456789abcdef0", // ← the ID, and not the ARN
    SubnetId: "subnet-0a1b2c3d",
    SecurityGroups: ["sg-0123456789abcdef0"],
  },
});
```

A file system can have one mount target in each Availability Zone. All mount targets of a file system must be in the same VPC, and your servers must be able to reach them through the security groups.

- Only `SecurityGroups` can change.
- Deploy can't compare `IpAddressType` with AWS, because AWS doesn't return it.
- Deploy waits until the mount target is available, and after a destroy until it is gone.

**Unmount the file system on your servers before you destroy the mount target.** Otherwise, programs that use it can hang or fail, and may lose what they haven't written yet. The files in the bucket stay. The mount target has a network interface in the subnet, so destroy the mount target before the subnet and the security groups.

## Permissions

Deploy needs `CreateMountTarget`, `GetMountTarget`, `UpdateMountTarget` and `DeleteMountTarget` of `s3files`.
