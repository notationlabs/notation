# AWS CloudHSM

A hardware security module (HSM) is a device that keeps cryptographic keys. AWS CloudHSM runs HSMs for you in a cluster, which keeps the same keys on each of them.

> **This resource is Untested.** It only follows AWS's documentation. Try it on a test account first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) it, even with `--override-loss-protection`. You can still destroy it.

| Class                           | Manages                    | Status       |
| :------------------------------ | :------------------------- | :----------- |
| [`CloudHSMV2Cluster`](#cluster) | A cluster without its HSMs | **Untested** |

AWS CloudHSM is an [optional service](./overview.md#optional-services), so install its package first:

```sh [Terminal]
@pm.add("@notation/blueprints-aws-cloudhsm-v2")
```

Import the class from the path of the service, `@notation/aws/resources/cloudhsm-v2`.

## Cluster

This creates an empty cluster in two subnets:

```ts [infra/keys.ts]
import { CloudHSMV2Cluster } from "@notation/aws/resources/cloudhsm-v2";

export const hsms = new CloudHSMV2Cluster("hsms", {
  config: {
    HsmType: "hsm2m.medium",
    Mode: "FIPS",
    SubnetIds: ["subnet-0a1b2c3d", "subnet-4e5f6a7b"],
    BackupRetentionPolicy: { Type: "DAYS", Value: "90" }, // ← how long AWS keeps backups
  },
});
```

**Deploy doesn't add HSMs or initialize the cluster.** Do both in AWS afterwards, because you must sign the certificate of the cluster yourself. Notation doesn't expose the password that AWS gives a new cluster.

Only `BackupRetentionPolicy`, `HsmType` and `TagList` can change. `TagList` is an object, such as `{ team: "security" }`.

**A change of `HsmType` starts a migration, which replaces the HSMs of the cluster.** Deploy waits until the cluster is active again. AWS goes back to the old type by itself if the migration fails, so check the type in AWS afterwards. If you go back to the old type later, you can lose users and keys that were added in the meantime.

**Destroying the cluster can make its keys unusable.** AWS refuses to delete a cluster that still has HSMs, so delete these in AWS first. Make sure that you have a backup that you can restore, with `SourceBackupId` of a new cluster.

## Permissions

Deploy needs `CreateCluster`, `DescribeClusters`, `ModifyCluster`, `DeleteCluster`, `TagResource` and `UntagResource` of `cloudhsm`. AWS also needs permissions of `ec2` to create the network interfaces and the security group of the cluster.
