# AWS Redshift Serverless

Redshift Serverless is a data warehouse. A namespace has the databases, and a workgroup provides the compute and the address for it. [Provisioned Redshift](./redshift.md) is a separate service.

There is no resource for the copy of backups to another Region, because AWS doesn't say what happens to the copies when you delete it.

> **Every resource on this page is Untested.** They only follow AWS's documentation, and no test of Notation runs them against AWS. Try them on a stage without production data first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) one, even with `--override-loss-protection`. You can still destroy them.

| Class                                                                     | Manages                                | Status       |
| :------------------------------------------------------------------------ | :------------------------------------- | :----------- |
| [`RedshiftServerlessNamespace`](#namespace)                               | Databases, users and encryption        | **Untested** |
| [`RedshiftServerlessWorkgroup`](#workgroup)                               | The compute and address of a namespace | **Untested** |
| [`RedshiftServerlessSnapshot`](#snapshot)                                 | A stored backup of a namespace         | **Untested** |
| [`RedshiftServerlessScheduledAction`](#scheduled-action)                  | Snapshots of a namespace on schedule   | **Untested** |
| [`RedshiftServerlessUsageLimit`](#usage-limit)                            | A limit on compute or data sharing     | **Untested** |
| [`RedshiftServerlessEndpointAccess`](#endpoint-access)                    | A VPC endpoint of a workgroup          | **Untested** |
| [`RedshiftServerlessCustomDomainAssociation`](#custom-domain-association) | A domain name of a workgroup           | **Untested** |

Redshift Serverless is an [optional service](./overview.md#optional-services), so install its package first:

```sh [Terminal]
@pm.add("@notation/blueprints-aws-redshift-serverless")
```

Import the classes from the path of the service, `@notation/aws/resources/redshift-serverless`.

Where you change a fixed parameter, deploy refuses the change. Declare another resource with a new ID and name, then remove the old one. Some parameters that AWS treats as optional are required here, because Notation doesn't know what AWS does when an update leaves them out.

## Namespace

```ts [infra/warehouse.ts]
import { RedshiftServerlessNamespace } from "@notation/aws/resources/redshift-serverless";

export const data = new RedshiftServerlessNamespace("data", {
  config: {
    NamespaceName: "shop",
    DbName: "shop",
    AdminUsername: "shop",
    ManageAdminPassword: true,
    LogExports: ["userlog", "connectionlog"],
    FinalSnapshotName: "shop-final",
  },
});
```

The outputs are `NamespaceArn`, `NamespaceId` and `AdminPasswordSecretArn`, the secret with the password if Redshift makes it.

| Parameter                                                                                  | Description                                                                                                                                                                                                             |
| :----------------------------------------------------------------------------------------- | :---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `NamespaceName`, `DbName`                                                                  | The name of the namespace, and of its first database. They can't change                                                                                                                                                 |
| `AdminUsername`, `AdminUserPassword`, `ManageAdminPassword`, `AdminPasswordSecretKmsKeyId` | See [Administrator](#administrator)                                                                                                                                                                                     |
| `KmsKeyId`                                                                                 | The ID or the ARN of the KMS key that encrypts the data, and not an alias. **A change encrypts all data again**, which takes about 15 minutes for 8 TB and blocks other operations. You can't go back to the key of AWS |
| `IamRoles`, `DefaultIamRoleArn`                                                            | All the roles of the namespace, and the one that `COPY` uses by default. Set both or neither                                                                                                                            |
| `LogExports`                                                                               | `"useractivitylog"`, `"userlog"`, `"connectionlog"`, or an empty list for none                                                                                                                                          |
| `IdentityConfiguration`                                                                    | What users of IAM Identity Center can do through IAM federation                                                                                                                                                         |
| `RedshiftIdcApplicationArn`                                                                | The application of IAM Identity Center. It can't change, and deploy doesn't read it back                                                                                                                                |
| `FinalSnapshotName`, `FinalSnapshotRetentionPeriod`, `SkipFinalSnapshot`                   | See [Delete a namespace](#delete-a-namespace)                                                                                                                                                                           |
| `Tags`                                                                                     | An object with a value for each key                                                                                                                                                                                     |

AWS takes only one of these settings in each request. Deploy sends them one after the other, and waits for each. If one is refused, the ones before it stay changed, and the next deploy continues with the rest. Deploy can stop waiting before a long change has finished. Then deploy again later.

Deploy refuses to remove a setting that you have set, because AWS doesn't say how to return it to its default. Give it another value instead.

Notation can't register a namespace with a lakehouse, and can't publish logs to S3 Tables.

### Administrator

Choose one of two ways to set the password. Neither puts it in the state, a plan or an error:

- **`ManageAdminPassword: true`** lets Redshift make the password and keep it in Secrets Manager. `AdminPasswordSecretKmsKeyId` chooses the KMS key of the secret.
- **`AdminUserPassword`** takes a credential of a [credential source](../../core/secrets.md#external-sources), together with `AdminUsername`. Deploy refuses a plain string, because it would end up in the state.

You can switch between the two. To switch back to `AdminUserPassword`, Redshift needs a new password. It also needs one with every change of `AdminUsername`, so that name can't change while Redshift makes the password. Redshift never returns the password, so deploy can't see that someone changed it.

### Delete a namespace

Every namespace needs either `FinalSnapshotName`, or `SkipFinalSnapshot: true` to lose its data. AWS keeps the final snapshot for `FinalSnapshotRetentionPeriod` days. AWS doesn't say how long it keeps the snapshot without this.

- Redshift refuses to delete a namespace that has a workgroup. If you declare both, deploy deletes the workgroup first.
- If a snapshot already has the name, deploy and destroy delete nothing. Set `FinalSnapshotName` to a new name, deploy, and delete the namespace again.
- **Expect to lose the recovery points in both cases**, because AWS doesn't say that it keeps them.
- **Nothing in Redshift protects a namespace from a delete**, so check the plan before you deploy or destroy.
- Notation never changes or deletes a namespace that it didn't create, also if someone deleted yours and made another one with the same name.

## Workgroup

```ts [infra/warehouse.ts]
import { RedshiftServerlessWorkgroup } from "@notation/aws/resources/redshift-serverless";

export const warehouse = new RedshiftServerlessWorkgroup("warehouse", {
  config: {
    WorkgroupName: "shop",
    NamespaceName: data.outputRef("NamespaceName"),
    BaseCapacity: 8,
    MaxCapacity: 64,
    SubnetIds: [
      "subnet-0123456789abcdef0",
      "subnet-0123456789abcdef1",
      "subnet-0123456789abcdef2",
    ],
    SecurityGroupIds: ["sg-0123456789abcdef0"],
  },
});
```

The outputs are `Endpoint`, an object with the `address` and the `port`, `WorkgroupArn` and `WorkgroupId`.

`WorkgroupName` and `NamespaceName` can't change. A namespace has one workgroup at most.

| Parameter                              | Description                                                                                                                                           |
| :------------------------------------- | :---------------------------------------------------------------------------------------------------------------------------------------------------- |
| `BaseCapacity`                         | The compute in RPUs, which is 4, a multiple of 8 up to 512, or a multiple of 32 up to 1024. **Without it, AWS uses 128.** A change can cancel queries |
| `MaxCapacity`                          | The most compute that AWS scales to, which limits the cost                                                                                            |
| `PricePerformanceTarget`               | `status`, which is `"ENABLED"` or `"DISABLED"`, and a `level` from 1 for the lowest cost to 100 for the most speed                                    |
| `SubnetIds`, `SecurityGroupIds`        | Subnets in at least two Availability Zones, or in three with `EnhancedVpcRouting`                                                                     |
| `EnhancedVpcRouting`                   | Whether traffic to other services goes through your VPC                                                                                               |
| `PubliclyAccessible`                   | `false` by default. Deploy makes a workgroup private again if someone opened it                                                                       |
| `Port`                                 | 5431 to 5455 or 8191 to 8215, and 5439 by default                                                                                                     |
| `IpAddressType`                        | `"ipv4"` or `"dualstack"`                                                                                                                             |
| `ConfigParameters`                     | Settings of the database by name, such as `{ search_path: "shop" }`. Deploy keeps the ones that you don't set                                         |
| `TrackName`                            | The release track, such as `"trailing"`. AWS can move the workgroup to it later                                                                       |
| `ExtraComputeForAutomaticOptimization` | Whether AWS uses extra compute to optimize tables. `false` by default                                                                                 |
| `Tags`                                 | An object with a value for each key                                                                                                                   |

AWS takes only one of these settings in each request, so deploy sends them one after the other, as for a [namespace](#namespace). Deploy refuses to remove a setting that you have set, except for the ones with a default in the table and `Tags`. It also refuses to remove a name from `ConfigParameters`.

`ConfigParameters` takes either `wlm_json_configuration` or limits for queries, such as `max_query_execution_time`. If you set one kind, deploy no longer sends the live values of the other.

**Destroying a workgroup also removes its usage limits and VPC endpoints.** The data stays in the namespace.

## Snapshot

**Destroying a snapshot deletes the backup.**

```ts [infra/backup.ts]
import { RedshiftServerlessSnapshot } from "@notation/aws/resources/redshift-serverless";

export const beforeMigration = new RedshiftServerlessSnapshot("before", {
  config: {
    SnapshotName: "shop-before-migration",
    NamespaceName: "shop",
    RetentionPeriod: 365,
  },
});
```

The namespace must be available and have a workgroup. Deploy waits until the snapshot is available.

`RetentionPeriod` is required, from 1 to 3653 days, so a snapshot of Notation always expires. Deploy changes it in place. **A shorter period can make AWS delete the snapshot early**, so check the plan before you deploy. `Tags` is an object with a value for each key.

## Scheduled action

This takes a snapshot every night and keeps it for a week:

```ts [infra/nightly.ts]
import { RedshiftServerlessScheduledAction } from "@notation/aws/resources/redshift-serverless";

export const nightly = new RedshiftServerlessScheduledAction("nightly", {
  config: {
    ScheduledActionName: "shop-nightly",
    ScheduledActionDescription: "Nightly backup",
    NamespaceName: "shop",
    RoleArn: "arn:aws:iam::111122223333:role/redshift-scheduler",
    Schedule: { cron: "0 2 * * ? *" },
    TargetAction: {
      createSnapshot: {
        namespaceName: "shop",
        snapshotNamePrefix: "shop-nightly",
        retentionPeriod: 7,
      },
    },
    StartTime: new Date("2027-02-01T00:00:00Z"),
    EndTime: new Date("2028-02-01T00:00:00Z"),
    Enabled: true,
  },
});
```

`Schedule` takes `cron` or `at`, with a date. The role must trust `scheduler.redshift.amazonaws.com` and allow the snapshot. All the parameters above are required. `NamespaceName` is fixed. Deploy doesn't read `Enabled` back, so it doesn't see a schedule that was turned off outside deploy.

Destroy removes the schedule. It doesn't delete the snapshots that the schedule made.

## Usage limit

```ts [infra/limits.ts]
import { RedshiftServerlessUsageLimit } from "@notation/aws/resources/redshift-serverless";

export const compute = new RedshiftServerlessUsageLimit("compute", {
  config: {
    ResourceArn: warehouse.outputRef("WorkgroupArn"),
    UsageType: "serverless-compute",
    Amount: 100,
    BreachAction: "deactivate",
  },
});
```

`UsageType` is `serverless-compute`, with `Amount` in RPU-hours, or `cross-region-datasharing`, with `Amount` in TB. `Period` is `daily`, `weekly` or `monthly`, the default. `BreachAction` is `log`, the default, `emit-metric` or `deactivate`. Deploy changes `Amount` and `BreachAction` in place. Deleting the workgroup also removes its limits.

Check that the workgroup has no limit of the same type and period before you deploy. AWS doesn't say whether it then makes a second one or returns the first.

## Endpoint access

```ts [infra/endpoint.ts]
import { RedshiftServerlessEndpointAccess } from "@notation/aws/resources/redshift-serverless";

export const endpoint = new RedshiftServerlessEndpointAccess("endpoint", {
  config: {
    EndpointName: "shop-reports",
    WorkgroupName: "shop",
    SubnetIds: ["subnet-0123456789abcdef0"],
    VpcSecurityGroupIds: ["sg-0123456789abcdef0"],
  },
});
```

For a workgroup of another account, set `OwnerAccount`. The owner's resource policy must allow you first.

Deploy changes `VpcSecurityGroupIds` in place. Send the whole list. Deploy doesn't read it back, so it doesn't see a change made outside deploy. The other parameters are fixed. Deploy doesn't wait for a new endpoint to become active. Destroy waits until it is gone. Deleting the workgroup also removes the endpoint.

## Custom domain association

Before you deploy, point a DNS `CNAME` record of the domain at the workgroup's endpoint, and get a validated ACM certificate for the domain.

```ts [infra/domain.ts]
import { RedshiftServerlessCustomDomainAssociation } from "@notation/aws/resources/redshift-serverless";

export const domain = new RedshiftServerlessCustomDomainAssociation("domain", {
  config: {
    WorkgroupName: "shop",
    CustomDomainName: "warehouse.example.com",
    CustomDomainCertificateArn:
      "arn:aws:acm:eu-west-1:111122223333:certificate/01234567-89ab-cdef-0123-456789abcdef",
  },
});
```

Deploy changes the certificate in place. A workgroup has one custom domain at most.

## Permissions

Deploy needs these actions of `redshift-serverless` for the resources that you declare:

| Resource                  | Actions                                                                                                                                                                          |
| :------------------------ | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Namespace                 | `CreateNamespace`, `GetNamespace`, `UpdateNamespace`, `DeleteNamespace`, `GetSnapshot`, `ListTagsForResource`, `TagResource`, `UntagResource`, and `iam:PassRole` for `IamRoles` |
| Workgroup                 | `CreateWorkgroup`, `GetWorkgroup`, `UpdateWorkgroup`, `DeleteWorkgroup`, `ListTagsForResource`, `TagResource`, `UntagResource`                                                   |
| Snapshot                  | `CreateSnapshot`, `GetSnapshot`, `UpdateSnapshot`, `DeleteSnapshot`, `ListTagsForResource`, `TagResource`, `UntagResource`                                                       |
| Scheduled action          | `CreateScheduledAction`, `GetScheduledAction`, `UpdateScheduledAction`, `DeleteScheduledAction`, `CreateSnapshot`, and `iam:PassRole`                                            |
| Usage limit               | `CreateUsageLimit`, `GetUsageLimit`, `UpdateUsageLimit`, `DeleteUsageLimit`                                                                                                      |
| Endpoint access           | `CreateEndpointAccess`, `GetEndpointAccess`, `UpdateEndpointAccess`, `DeleteEndpointAccess`, and the `ec2` actions for the VPC endpoint                                          |
| Custom domain association | `CreateCustomDomainAssociation`, `GetCustomDomainAssociation`, `UpdateCustomDomainAssociation`, `DeleteCustomDomainAssociation`, and `acm:DescribeCertificate`                   |
