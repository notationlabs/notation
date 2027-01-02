# AWS Redshift Serverless

These resources manage the settings around a Redshift Serverless namespace and workgroup. A namespace holds the databases, and a workgroup provides the compute. [Provisioned Redshift](./redshift.md) is a separate service.

Notation has no resource for the namespace or the workgroup themselves. AWS wants their settings in separate update requests, which Notation can't send yet. Create them with another tool and pass their names. There is also no resource for the copy of backups to another Region, because AWS doesn't say what happens to the copies when you delete it.

> **Every resource on this page is Untested.** They only follow AWS's documentation, and no test of Notation runs them against AWS. Try them on a stage without production data first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) one, even with `--override-loss-protection`. You can still destroy them.

| Class                                                                     | Manages                              | Status       |
| :------------------------------------------------------------------------ | :----------------------------------- | :----------- |
| [`RedshiftServerlessSnapshot`](#snapshot)                                 | A stored backup of a namespace       | **Untested** |
| [`RedshiftServerlessScheduledAction`](#scheduled-action)                  | Snapshots of a namespace on schedule | **Untested** |
| [`RedshiftServerlessUsageLimit`](#usage-limit)                            | A limit on compute or data sharing   | **Untested** |
| [`RedshiftServerlessEndpointAccess`](#endpoint-access)                    | A VPC endpoint of a workgroup        | **Untested** |
| [`RedshiftServerlessCustomDomainAssociation`](#custom-domain-association) | A domain name of a workgroup         | **Untested** |

Redshift Serverless is an [optional service](./overview.md#optional-services), so install its package first:

```sh [Terminal]
@pm.add("@notation/blueprints-aws-redshift-serverless")
```

Import the classes from the path of the service, `@notation/aws/resources/redshift-serverless`.

Where you change a fixed parameter, deploy refuses the change. Declare another resource with a new ID and name, then remove the old one. Some parameters that AWS treats as optional are required here, because Notation doesn't know what AWS does when an update leaves them out.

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
    ResourceArn:
      "arn:aws:redshift-serverless:eu-west-1:111122223333:workgroup/01234567-89ab-cdef-0123-456789abcdef",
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

| Resource                  | Actions                                                                                                                                                        |
| :------------------------ | :------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Snapshot                  | `CreateSnapshot`, `GetSnapshot`, `UpdateSnapshot`, `DeleteSnapshot`, `ListTagsForResource`, `TagResource`, `UntagResource`                                     |
| Scheduled action          | `CreateScheduledAction`, `GetScheduledAction`, `UpdateScheduledAction`, `DeleteScheduledAction`, `CreateSnapshot`, and `iam:PassRole`                          |
| Usage limit               | `CreateUsageLimit`, `GetUsageLimit`, `UpdateUsageLimit`, `DeleteUsageLimit`                                                                                    |
| Endpoint access           | `CreateEndpointAccess`, `GetEndpointAccess`, `UpdateEndpointAccess`, `DeleteEndpointAccess`, and the `ec2` actions for the VPC endpoint                        |
| Custom domain association | `CreateCustomDomainAssociation`, `GetCustomDomainAssociation`, `UpdateCustomDomainAssociation`, `DeleteCustomDomainAssociation`, and `acm:DescribeCertificate` |
