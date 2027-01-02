# AWS Storage Gateway

AWS Storage Gateway connects your own servers to storage in AWS. A volume gateway offers disks over iSCSI, a tape gateway offers virtual tapes to backup software, and a file gateway gives access to file systems.

> **These resources are Untested.** They only follow AWS's documentation. Try them on a test account first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) one of them, even with `--override-loss-protection`. You can still destroy them.

| Class                                                                          | Manages                                                        | Status       |
| :----------------------------------------------------------------------------- | :------------------------------------------------------------- | :----------- |
| [`StorageGatewayAutomaticTapeCreationPolicy`](#automatic-tape-creation-policy) | The tapes that a gateway creates by itself                     | **Untested** |
| [`StorageGatewayTapePool`](#tape-pool)                                         | Where tapes go when they are archived, and for how long        | **Untested** |
| [`StorageGatewayChapCredentials`](#chap-credentials)                           | The secrets that a client and a volume use to check each other | **Untested** |
| [`StorageGatewayFileSystemAssociation`](#file-system-association)              | The access of a gateway to an Amazon FSx file system           | **Untested** |

Storage Gateway is an [optional service](./overview.md#optional-services), so install its package first:

```sh [Terminal]
@pm.add("@notation/blueprints-aws-storage-gateway")
```

Import the classes from the path of the service, `@notation/aws/resources/storage-gateway`.

Notation has no resource for gateways or volumes. Create them outside Notation and pass their ARNs.

## Automatic tape creation policy

```ts [infra/backup.ts]
import { StorageGatewayAutomaticTapeCreationPolicy } from "@notation/aws/resources/storage-gateway";

export const tapes = new StorageGatewayAutomaticTapeCreationPolicy("tapes", {
  config: {
    GatewayARN:
      "arn:aws:storagegateway:eu-west-1:111122223333:gateway/sgw-12A3456B",
    AutomaticTapeCreationRules: [
      {
        TapeBarcodePrefix: "SHOP",
        PoolId: "GLACIER",
        TapeSizeInBytes: 107374182400,
        MinimumNumTapes: 2,
      },
    ],
  },
});
```

The gateway creates a tape when fewer than `MinimumNumTapes` are available. Set `Worm` to `true` for tapes that can't be overwritten after they are archived.

`GatewayARN` is fixed. Deploy changes the rules in place, and replaces all of them together. A gateway has one policy, and deploy refuses a gateway that already has one. If someone else sets a policy just before deploy does, deploy overwrites it.

Destroying the policy stops the automatic creation. The tapes stay, and AWS charges for what they store.

## Tape pool

```ts [infra/backup.ts]
import { StorageGatewayTapePool } from "@notation/aws/resources/storage-gateway";

export const yearly = new StorageGatewayTapePool("tapes:yearly", {
  config: {
    PoolName: "yearly",
    StorageClass: "DEEP_ARCHIVE",
    RetentionLockType: "GOVERNANCE",
    RetentionLockTimeInDays: 365,
  },
});
```

Use the output `PoolARN` as the `PoolId` of an automatic tape creation policy. Tapes take the storage class and the lock of their pool.

**Nobody can delete an archived tape before the time of a `"COMPLIANCE"` lock is over**, not even the owner of the account. With `"GOVERNANCE"`, a user with a special permission can.

Nothing in a pool can change, and this resource doesn't manage its tags. AWS refuses to delete a pool that has tapes, or that a policy uses.

## CHAP credentials

CHAP makes an iSCSI client prove that it knows a secret before it can use a volume. Keep the secrets in a [credential source](../../core/secrets.md), so that they never reach the state:

```ts [infra/backup.ts]
import { StorageGatewayChapCredentials } from "@notation/aws/resources/storage-gateway";
import { sources } from "@notation/std/resources";

const initiatorSecret = new sources.Env("volume:initiator-secret", {
  config: { key: "INITIATOR_SECRET", track: "hmac" },
});

export const fileServer = new StorageGatewayChapCredentials(
  "volume:file-server",
  {
    config: {
      TargetARN:
        "arn:aws:storagegateway:eu-west-1:111122223333:gateway/sgw-12A3456B/target/iqn.1997-05.com.amazon:orders",
      InitiatorName: "iqn.1991-05.com.microsoft:files.example.com",
      SecretToAuthenticateInitiator: initiatorSecret.credentials.value,
    },
  },
);
```

Set `SecretToAuthenticateTarget` too if the client also checks the volume. Each secret has 12 to 16 bytes. Deploy can't see whether someone changed a secret, and refuses to remove `SecretToAuthenticateTarget` after you set it.

**A change of a secret closes the connections to the volume.** The clients must connect again with the new one.

`TargetARN` and `InitiatorName` can't change. Deploy refuses credentials that already exist. If someone else sets them just before deploy does, deploy overwrites them.

## File system association

This gives an FSx File Gateway access to an Amazon FSx file system. AWS doesn't offer this kind of gateway to new customers anymore.

```ts [infra/files.ts]
import { StorageGatewayFileSystemAssociation } from "@notation/aws/resources/storage-gateway";
import { sources } from "@notation/std/resources";

const filesPassword = new sources.Env("files:password", {
  config: { key: "FILES_PASSWORD", track: "hmac" },
});

export const files = new StorageGatewayFileSystemAssociation("files", {
  config: {
    GatewayARN:
      "arn:aws:storagegateway:eu-west-1:111122223333:gateway/sgw-12A3456B",
    LocationARN:
      "arn:aws:fsx:eu-west-1:111122223333:file-system/fs-0123456789abcdef0",
    UserName: "gateway",
    Password: filesPassword.credentials.value,
    CacheAttributes: { CacheStaleTimeoutInSeconds: 300 },
  },
});
```

The user must belong to the FSx delegated administrators group and have access to the share `D$`. Deploy doesn't notice if someone changes the user name or the password in AWS.

`GatewayARN`, `LocationARN` and `EndpointNetworkConfiguration` can't change. Deploy refuses to remove `AuditDestinationARN` or `CacheAttributes` after you set it. `Tags` is an object, and deploy removes a tag that isn't in your code.

A destroy waits until the gateway has finished its uploads, and the files stay in FSx. AWS doesn't document how it answers for an association that is gone. If a destroy ends with an error, check in AWS whether the association still exists.

## Permissions

Deploy needs these permissions of `storagegateway`:

| Resource                       | Permissions                                                                                                                                                                            |
| :----------------------------- | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Automatic tape creation policy | `UpdateAutomaticTapeCreationPolicy`, `ListAutomaticTapeCreationPolicies`, `DeleteAutomaticTapeCreationPolicy`                                                                          |
| Tape pool                      | `CreateTapePool`, `ListTapePools`, `DeleteTapePool`                                                                                                                                    |
| CHAP credentials               | `UpdateChapCredentials`, `DescribeChapCredentials`, `DeleteChapCredentials`                                                                                                            |
| File system association        | `AssociateFileSystem`, `DescribeFileSystemAssociations`, `UpdateFileSystemAssociation`, `DisassociateFileSystem`, `AddTagsToResource`, `RemoveTagsFromResource`, `ListTagsForResource` |
