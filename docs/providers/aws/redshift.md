# AWS Redshift

These resources manage a provisioned Redshift cluster and the settings around it, such as its subnet group, its schedules and its limits. [Redshift Serverless](./redshift-serverless.md) is a separate service.

> **Every resource on this page is Untested.** They only follow AWS's documentation, and no test of Notation runs them against AWS. Try them on a stage without production data first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) one, even with `--override-loss-protection`. You can still destroy them.

| Class                                                                        | Manages                                                   | Status       |
| :--------------------------------------------------------------------------- | :-------------------------------------------------------- | :----------- |
| [`RedshiftCluster`](#cluster)                                                | A cluster and its databases                               | **Untested** |
| [`RedshiftClusterSubnetGroup`](#cluster-subnet-group)                        | The VPC subnets that a cluster can use                    | **Untested** |
| [`RedshiftClusterSecurityGroup`](#cluster-security-group)                    | A security group for clusters outside a VPC               | **Untested** |
| [`RedshiftEndpointAuthorization`](#endpoint-authorization)                   | Another account's access to a cluster                     | **Untested** |
| [`RedshiftEndpointAccess`](#endpoint-access)                                 | A Redshift-managed VPC endpoint                           | **Untested** |
| [`RedshiftSnapshotSchedule`](#snapshot-schedule)                             | When clusters take snapshots                              | **Untested** |
| [`RedshiftSnapshotCopyGrant`](#snapshot-copy-grant)                          | The KMS key that encrypts snapshots copied to a Region    | **Untested** |
| [`RedshiftScheduledAction`](#scheduled-action)                               | A scheduled pause, resume or resize                       | **Untested** |
| [`RedshiftUsageLimit`](#usage-limit)                                         | A limit on the use of a cluster feature                   | **Untested** |
| [`RedshiftEventSubscription`](#event-subscription)                           | Event notifications to an SNS topic                       | **Untested** |
| [`RedshiftAuthenticationProfile`](#authentication-profile)                   | Connection settings for database drivers                  | **Untested** |
| [`RedshiftHsmClientCertificate`](#hsm-client-certificate)                    | The certificate that a cluster uses to connect to an HSM  | **Untested** |
| [`RedshiftIntegration`](#integration)                                        | A zero-ETL or S3 event integration                        | **Untested** |
| [`RedshiftIdcApplication`](#iam-identity-center-application)                 | The Redshift application in IAM Identity Center           | **Untested** |
| [`RedshiftQev2IdcApplication`](#query-editor-v2-identity-center-application) | The Query Editor v2 application in IAM Identity Center    | **Untested** |
| [`RedshiftClusterParameterGroup`](#cluster-parameter-group)                  | The settings of the databases of a cluster                | **Untested** |
| [`RedshiftClusterSnapshot`](#cluster-snapshot)                               | A backup of a cluster that stays until someone deletes it | **Untested** |
| [`RedshiftLogging`](#audit-logging)                                          | Where a cluster writes its audit logs                     | **Untested** |
| [`RedshiftSnapshotCopyConfiguration`](#snapshot-copy)                        | The copy of each snapshot to another Region               | **Untested** |

There's no resource for an HSM configuration. Its partition password would be stored and shown as plain text, so create the configuration with another tool.

Redshift is an [optional service](./overview.md#optional-services), so install its package first:

```sh [Terminal]
@pm.add("@notation/blueprints-aws-redshift")
```

Import the classes from the path of the service, `@notation/aws/resources/redshift`.

## Changes and deletes

Where a resource has no parameter that you can change, or you change a fixed one, deploy refuses the change. Declare another resource with a new ID and name, then remove the old one.

Deploy never takes over a resource that it didn't create. It fails if the name already exists. Use lowercase names, because deploy also fails if AWS returns a name in another case.

**The delete of a [cluster](#cluster) or a [snapshot](#cluster-snapshot) deletes data.** The end of a [snapshot copy](#snapshot-copy) can delete the copies. The other deletes remove settings and access.

Only the integration, the two Identity Center applications, the parameter group and the cluster snapshot have `Tags`, an object with a value for each key. The other resources don't manage tags.

Some parameters that AWS treats as optional are required here, because Notation doesn't know what AWS does when an update leaves them out.

## Cluster

This creates a cluster with two nodes in the [subnet group](#cluster-subnet-group) below:

```ts [infra/warehouse.ts]
import { RedshiftCluster } from "@notation/aws/resources/redshift";

export const warehouse = new RedshiftCluster("warehouse", {
  config: {
    ClusterIdentifier: "shop-warehouse",
    DBName: "shop",
    NodeType: "ra3.large",
    ClusterType: "multi-node",
    NumberOfNodes: 2,
    MasterUsername: "warehouse_admin",
    ManageMasterPassword: true, // <- AWS keeps the password in Secrets Manager
    ClusterSubnetGroupName: "shop-warehouse",
    VpcSecurityGroupIds: ["sg-0123456789abcdef0"],
    Encrypted: true,
    PubliclyAccessible: false,
  },
});
```

Deploy waits until the cluster is available. The output `Endpoint` has its `Address` and `Port`, and `ClusterNamespaceArn` is the ARN of its namespace.

**Destroying a cluster deletes its databases and its automated snapshots, without a final snapshot.** To keep the data, take a [manual snapshot](#cluster-snapshot) first. Deploy and [`notation destroy`](../../cli/destroy.md) ask you to approve the loss.

For the password of the admin user, set `ManageMasterPassword` to `true`, or set `MasterUserPassword` from an environment variable. Don't set both. Notation marks `MasterUserPassword` as [sensitive](../../core/secrets.md), so neither the state nor the output shows it.

| Parameter                                  | Description                                                                                   |
| :----------------------------------------- | :-------------------------------------------------------------------------------------------- |
| `ClusterIdentifier`                        | Required, fixed. 1 to 63 lowercase letters, digits and single hyphens, starting with a letter |
| `NodeType`                                 | Required. Such as `"ra3.large"` or `"rg.large"`                                               |
| `MasterUsername`                           | Required, fixed. The name of the admin user                                                   |
| `DBName`                                   | Fixed. The first database                                                                     |
| `ClusterSubnetGroupName`                   | Fixed. The subnets that the cluster can use                                                   |
| `ClusterType`, `NumberOfNodes`             | `"single-node"`, or `"multi-node"` with the number of nodes                                   |
| `Encrypted`, `KmsKeyId`                    | The encryption. Give the key as an ARN                                                        |
| `IamRoles`                                 | Fixed. The roles that the cluster can use                                                     |
| `DefaultIamRoleArn`                        | Which of the roles is the default                                                             |
| `AutomatedSnapshotRetentionPeriod`         | How many days AWS keeps automated snapshots. **`0` deletes the existing ones**                |
| `SnapshotScheduleIdentifier`               | The [snapshot schedule](#snapshot-schedule) of the cluster                                    |
| `RedshiftIdcApplicationArn`, `CatalogName` | Fixed. The Identity Center application, and the name of the cluster's catalog                 |

The class also takes the other settings of `CreateCluster`, such as `VpcSecurityGroupIds`, `PreferredMaintenanceWindow`, `ClusterParameterGroupName` and `MultiAZ`.

**An update sends all the settings in your code, not only the one that you changed.** Some changes resize or restart the cluster, and it's unavailable for a while. Check the change in the Redshift documentation first. Once you have set an optional parameter, deploy can refuse to remove it. Set it to another value instead.

AWS doesn't return some settings in the form that it takes them, such as `ClusterType`, `Port`, `MultiAZ`, and the security and parameter groups. Deploy doesn't see a change that was made to them outside deploy.

Deploy can't rename a cluster, and doesn't manage its tags.

## Cluster subnet group

A cluster uses the subnets of its group. Deploy changes the description and the subnets in place.

```ts [infra/warehouse.ts]
import { RedshiftClusterSubnetGroup } from "@notation/aws/resources/redshift";

export const subnets = new RedshiftClusterSubnetGroup("subnets", {
  config: {
    ClusterSubnetGroupName: "shop-warehouse",
    Description: "Private subnets of the warehouse",
    SubnetIds: ["subnet-0123456789abcdef0", "subnet-0fedcba9876543210"],
  },
});
```

Deploy doesn't read `SubnetIds` back, so it doesn't see a change that was made to them outside deploy. AWS refuses to delete a group that a cluster uses.

## Cluster security group

A cluster security group is for clusters outside a VPC. Clusters in a VPC use EC2 security groups. `ClusterSecurityGroupName` and `Description` are required and fixed. AWS reserves the name `Default`. Notation doesn't manage the group's access rules.

## Endpoint authorization

This lets another account create a Redshift-managed endpoint to your cluster:

```ts [infra/sharing.ts]
import { RedshiftEndpointAuthorization } from "@notation/aws/resources/redshift";

export const analysts = new RedshiftEndpointAuthorization("analysts", {
  config: {
    ClusterIdentifier: "shop-warehouse",
    Account: "111122223333",
  },
});
```

Leave out `VpcIds` to allow every VPC of the account, or list the VPCs. All three parameters are fixed, and deploy doesn't read `VpcIds` back.

Destroy revokes the whole authorization. It doesn't force the removal of endpoints that the other account made, so delete them first if AWS refuses.

## Endpoint access

```ts [infra/endpoint.ts]
import { RedshiftEndpointAccess } from "@notation/aws/resources/redshift";

export const endpoint = new RedshiftEndpointAccess("endpoint", {
  config: {
    EndpointName: "shop-reports",
    ClusterIdentifier: "shop-warehouse",
    SubnetGroupName: "shop-warehouse",
    VpcSecurityGroupIds: ["sg-0123456789abcdef0"],
  },
});
```

Set `ResourceOwner` to the owner's account ID for a cluster of another account. The cluster needs relocation or Multi-AZ turned on.

Deploy changes `VpcSecurityGroupIds` in place. Send the whole list. Deploy doesn't read it back, so it doesn't see a change made outside deploy. Deploy doesn't wait for a new endpoint to become active. If a following update fails because of the endpoint's state, deploy again later. Destroy waits until the endpoint is gone.

## Snapshot schedule

```ts [infra/backups.ts]
import { RedshiftSnapshotSchedule } from "@notation/aws/resources/redshift";

export const schedule = new RedshiftSnapshotSchedule("schedule", {
  config: {
    ScheduleIdentifier: "shop12hours",
    ScheduleDefinitions: ["rate(12 hours)"],
  },
});
```

Use letters and digits in `ScheduleIdentifier`. Deploy changes `ScheduleDefinitions` in place. `ScheduleDescription` is optional and fixed. Notation doesn't attach the schedule to clusters. Detach it from all clusters before you destroy it.

## Snapshot copy grant

`SnapshotCopyGrantName` is required. `KmsKeyId` is optional, and Redshift uses the Region's default key without it. Both are fixed. Declare the grant in the destination Region of the copy. Turn off the copy for the clusters that use the grant before you destroy it.

## Scheduled action

This pauses a cluster every weekday evening:

```ts [infra/schedule.ts]
import { RedshiftScheduledAction } from "@notation/aws/resources/redshift";

export const pause = new RedshiftScheduledAction("pause", {
  config: {
    ScheduledActionName: "shop-pause",
    ScheduledActionDescription: "Pause at night",
    TargetAction: { PauseCluster: { ClusterIdentifier: "shop-warehouse" } },
    Schedule: "cron(0 20 ? * MON-FRI *)",
    IamRole: "arn:aws:iam::111122223333:role/redshift-scheduler",
    StartTime: new Date("2027-02-01T00:00:00Z"),
    EndTime: new Date("2028-02-01T00:00:00Z"),
    Enable: true,
  },
});
```

`TargetAction` takes `PauseCluster`, `ResumeCluster` or `ResizeCluster`. The role must trust `scheduler.redshift.amazonaws.com` and allow the action. All the parameters above are required. Deploy doesn't read `Enable` back, so it doesn't see a schedule that was turned off outside deploy.

## Usage limit

This limit logs when the queries that use Spectrum have scanned 10 TB in a month:

```ts [infra/limits.ts]
import { RedshiftUsageLimit } from "@notation/aws/resources/redshift";

export const spectrum = new RedshiftUsageLimit("spectrum", {
  config: {
    ClusterIdentifier: "shop-warehouse",
    FeatureType: "spectrum",
    LimitType: "data-scanned",
    Amount: 10,
  },
});
```

Use `data-scanned` for `spectrum` and `cross-region-datasharing`, with `Amount` in TB. Use `time` for `concurrency-scaling` and `extra-compute-for-automatic-optimization`, with `Amount` in minutes. `Period` is `daily`, `weekly` or `monthly`, the default. `BreachAction` is `log`, the default, `emit-metric` or `disable`. Deploy changes `Amount` and `BreachAction` in place.

## Event subscription

```ts [infra/alerts.ts]
import { RedshiftEventSubscription } from "@notation/aws/resources/redshift";

export const alerts = new RedshiftEventSubscription("alerts", {
  config: {
    SubscriptionName: "shop-alerts",
    SnsTopicArn: "arn:aws:sns:eu-west-1:111122223333:warehouse",
    SourceType: "cluster",
    SourceIds: ["shop-warehouse"],
    EventCategories: ["monitoring"],
    Severity: "ERROR",
    Enabled: true,
  },
});
```

All the parameters above are required, and deploy changes all but the name in place. Deploy fails if the subscription can't use the topic.

## Authentication profile

```ts [infra/drivers.ts]
import { RedshiftAuthenticationProfile } from "@notation/aws/resources/redshift";

export const profile = new RedshiftAuthenticationProfile("profile", {
  config: {
    AuthenticationProfileName: "shop-reports",
    AuthenticationProfileContent: JSON.stringify({
      AllowDBUserOverride: "1",
    }),
  },
});
```

Deploy changes the content in place. **Don't put secrets in it**, because Notation stores it in the state and shows it in plans.

## HSM client certificate

`HsmClientCertificateIdentifier` is the only parameter. Store the public key of the certificate in your HSM. AWS refuses to delete a certificate that is in use.

## Integration

A zero-ETL integration copies data from a source, such as a DynamoDB table, into a Redshift warehouse:

```ts [infra/integration.ts]
import { RedshiftIntegration } from "@notation/aws/resources/redshift";

export const orders = new RedshiftIntegration("orders", {
  config: {
    IntegrationName: "shop-orders",
    Description: "Orders for reports",
    SourceArn: "arn:aws:dynamodb:eu-west-1:111122223333:table/orders",
    TargetArn:
      "arn:aws:redshift-serverless:eu-west-1:111122223333:namespace/01234567-89ab-cdef-0123-456789abcdef",
  },
});
```

`SourceArn`, `TargetArn`, `KMSKeyId` and `AdditionalEncryptionContext` are fixed. Deploy changes the name, the description and the tags in place. It waits while AWS creates, changes, syncs or deletes the integration.

Destroy stops the replication. According to AWS, the warehouse keeps the data that it already has.

## IAM Identity Center application

`IdcInstanceArn`, `RedshiftIdcApplicationName`, `IdcDisplayName`, `IamRoleArn`, `IdentityNamespace`, `AuthorizedTokenIssuerList` and `ServiceIntegrations` are required. The last two are lists. `ApplicationType` and `SsoTagKeys` are optional and fixed.

## Query editor v2 Identity Center application

`IdcInstanceArn`, `Qev2IdcApplicationName` and `IdcDisplayName` are required. Deploy changes the display name and the tags in place.

## Cluster parameter group

A parameter group has the settings of the databases of a cluster. This one refuses connections without SSL:

```ts [infra/warehouse.ts]
import { RedshiftClusterParameterGroup } from "@notation/aws/resources/redshift";

export const settings = new RedshiftClusterParameterGroup("settings", {
  config: {
    ParameterGroupName: "shop-warehouse",
    ParameterGroupFamily: "redshift-2.0",
    Description: "Settings of the warehouse",
    Parameters: [{ ParameterName: "require_ssl", ParameterValue: "true" }],
  },
});
```

Use it in a cluster with `ClusterParameterGroupName: settings.outputRef("ParameterGroupName")`.

`ParameterGroupName`, `ParameterGroupFamily` and `Description` are required and fixed. Deploy changes `Parameters` and `Tags` in place.

- **Deploy resets every parameter that isn't in your code**, including one that someone else set.
- **A change reaches every cluster that uses the group.** Deploy never reboots a cluster, so a static parameter waits until you do.
- **Don't put a secret in a value.** Notation stores the values in the state and shows them in plans.
- Set `ApplyType` to `"static"` or `"dynamic"` only for `wlm_json_configuration`. Deploy can't read it back.

Redshift refuses to delete a group that a cluster uses. Move each cluster to another group first.

## Cluster snapshot

A manual snapshot is a backup that stays after you delete the cluster. This takes one before a migration:

```ts [infra/backups.ts]
import { RedshiftClusterSnapshot } from "@notation/aws/resources/redshift";

export const beforeMigration = new RedshiftClusterSnapshot("before-migration", {
  config: {
    SnapshotIdentifier: "shop-before-migration",
    ClusterIdentifier: "shop-warehouse",
  },
});
```

To keep an automated snapshot, which Redshift deletes after some days, copy it. Set `SourceSnapshotIdentifier` in place of `ClusterIdentifier`.

| Parameter                         | Description                                                                                                |
| :-------------------------------- | :--------------------------------------------------------------------------------------------------------- |
| `SnapshotIdentifier`              | Required, fixed. The name of the snapshot in lowercase, up to 255 characters                               |
| `ClusterIdentifier`               | Fixed. The cluster to back up                                                                              |
| `SourceSnapshotIdentifier`        | Fixed. The automated snapshot to copy, such as `"rs:shop-2027-01-01-03-00-00"`                             |
| `SourceSnapshotClusterIdentifier` | Fixed. The cluster of the automated snapshot. AWS needs it if your IAM policy names the cluster            |
| `ManualSnapshotRetentionPeriod`   | The days after which Redshift deletes the snapshot, from 1 to 3,653. Defaults to `-1`, which keeps it      |
| `AllowDeletion`                   | Whether deploy and destroy may delete the snapshot, or make Redshift delete it sooner. Defaults to `false` |
| `Tags`                            | All the tags of the snapshot                                                                               |

The outputs are `SnapshotArn` and `SnapshotCreateTime`. Deploy waits until the snapshot is available.

**Deploy and destroy refuse to delete a snapshot until you allow it**, because it can be the last copy of your data. To delete one:

1. Set `AllowDeletion` to `true` and deploy.
2. Remove the snapshot from your code and deploy, or run `notation destroy`.

Deploy also refuses to shorten `ManualSnapshotRetentionPeriod` without `AllowDeletion`. If someone made the period longer outside Notation, deploy fails until you set that period in your code. If someone deleted the snapshot and another one has its name now, deploy keeps that one.

**With a limited retention, the next deploy takes a new snapshot after Redshift deletes the old one.** The new one has the data of that day. Remove the resource from your code before then.

If the snapshot fails, deploy stops and names its state. Delete it in Redshift, then deploy again. Notation doesn't manage which accounts can restore a snapshot.

## Audit logging

Redshift can log the connections, the users and the queries of a cluster:

```ts [infra/warehouse.ts]
import { RedshiftLogging } from "@notation/aws/resources/redshift";

export const audit = new RedshiftLogging("audit", {
  config: {
    ClusterIdentifier: warehouse.outputRef("ClusterIdentifier"),
    LogDestinationType: "cloudwatch",
    LogExports: ["connectionlog", "userlog"],
  },
});
```

| Parameter            | Description                                                                                              |
| :------------------- | :------------------------------------------------------------------------------------------------------- |
| `ClusterIdentifier`  | Required, fixed                                                                                          |
| `LogDestinationType` | Required. `"cloudwatch"` or `"s3"`                                                                       |
| `LogExports`         | Which logs to write: `"connectionlog"`, `"userlog"` and `"useractivitylog"`. Required for CloudWatch     |
| `BucketName`         | Required for S3. The bucket must be in the Region of the cluster, and its policy must let Redshift write |
| `S3KeyPrefix`        | For S3, what the key of each log object starts with                                                      |

`"useractivitylog"` has the text of the queries, which can include personal data and secrets. It also needs the parameter `enable_user_activity_logging` in the [parameter group](#cluster-parameter-group).

Deploy refuses a cluster that already has audit logging, and changes the destination in place. It refuses to remove `S3KeyPrefix` or `LogExports`, because AWS doesn't document whether the update clears them. Set the value that you want instead.

Destroy turns audit logging off, and keeps the logs. Redshift can also publish system tables to S3 Tables. Notation doesn't manage that, and never turns it off.

## Snapshot copy

Redshift can copy each snapshot of a cluster to another Region, so that you can restore it there:

```ts [infra/backups.ts]
import { RedshiftSnapshotCopyConfiguration } from "@notation/aws/resources/redshift";

export const copies = new RedshiftSnapshotCopyConfiguration("copies", {
  config: {
    ClusterIdentifier: warehouse.outputRef("ClusterIdentifier"),
    DestinationRegion: "eu-central-1",
    RetentionPeriod: 7,
  },
});
```

| Parameter                       | Description                                                                                                                          |
| :------------------------------ | :----------------------------------------------------------------------------------------------------------------------------------- |
| `ClusterIdentifier`             | Required, fixed                                                                                                                      |
| `DestinationRegion`             | Required, fixed                                                                                                                      |
| `SnapshotCopyGrantName`         | Fixed. The [snapshot copy grant](#snapshot-copy-grant) in the other Region. A cluster that is encrypted with a KMS key needs it      |
| `RetentionPeriod`               | Required. How many days Redshift keeps the copy of an automated snapshot, from 1 to 35                                               |
| `ManualSnapshotRetentionPeriod` | How many days Redshift keeps the copy of a manual snapshot, from 1 to 3,653, or `-1` to keep it. A change only applies to new copies |
| `DeleteOlderCopies`             | Lets deploy lower `RetentionPeriod`. Defaults to `false`                                                                             |

**A lower `RetentionPeriod` deletes every automated copy that is older.** Deploy refuses it unless you also set `DeleteOlderCopies` to `true`.

**Destroy stops the copying. AWS doesn't document whether the automated copies stay in the other Region**, so deploy and destroy ask you to approve the loss. Check the copies there first, and copy the ones that you need to manual snapshots.

Deploy doesn't notice if someone changes the Region or the grant outside Notation. If the Region differs, it refuses to change or stop the copying.

## Permissions

Deploy needs these actions of `redshift` for the resources that you declare:

| Resource                | Actions                                                                                                                                                                                                              |
| :---------------------- | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Cluster                 | `CreateCluster`, `DescribeClusters`, `ModifyCluster`, `ModifyClusterIamRoles`, `ModifyClusterSnapshotSchedule`, `DeleteCluster`, and `iam:PassRole` for the roles                                                    |
| Cluster subnet group    | `CreateClusterSubnetGroup`, `DescribeClusterSubnetGroups`, `ModifyClusterSubnetGroup`, `DeleteClusterSubnetGroup`                                                                                                    |
| Cluster security group  | `CreateClusterSecurityGroup`, `DescribeClusterSecurityGroups`, `DeleteClusterSecurityGroup`                                                                                                                          |
| Endpoint authorization  | `AuthorizeEndpointAccess`, `DescribeEndpointAuthorization`, `RevokeEndpointAccess`                                                                                                                                   |
| Endpoint access         | `CreateEndpointAccess`, `DescribeEndpointAccess`, `ModifyEndpointAccess`, `DeleteEndpointAccess`, and the `ec2` actions for the VPC endpoint                                                                         |
| Snapshot schedule       | `CreateSnapshotSchedule`, `DescribeSnapshotSchedules`, `ModifySnapshotSchedule`, `DeleteSnapshotSchedule`                                                                                                            |
| Snapshot copy grant     | `CreateSnapshotCopyGrant`, `DescribeSnapshotCopyGrants`, `DeleteSnapshotCopyGrant`                                                                                                                                   |
| Scheduled action        | `CreateScheduledAction`, `DescribeScheduledActions`, `ModifyScheduledAction`, `DeleteScheduledAction`, and `iam:PassRole`                                                                                            |
| Usage limit             | `CreateUsageLimit`, `DescribeUsageLimits`, `ModifyUsageLimit`, `DeleteUsageLimit`                                                                                                                                    |
| Event subscription      | `CreateEventSubscription`, `DescribeEventSubscriptions`, `ModifyEventSubscription`, `DeleteEventSubscription`                                                                                                        |
| Authentication profile  | `CreateAuthenticationProfile`, `DescribeAuthenticationProfiles`, `ModifyAuthenticationProfile`, `DeleteAuthenticationProfile`                                                                                        |
| HSM client certificate  | `CreateHsmClientCertificate`, `DescribeHsmClientCertificates`, `DeleteHsmClientCertificate`                                                                                                                          |
| Integration             | `CreateIntegration`, `DescribeIntegrations`, `ModifyIntegration`, `DeleteIntegration`, `CreateTags`, `DeleteTags`                                                                                                    |
| Identity Center apps    | `CreateRedshiftIdcApplication`, `DescribeRedshiftIdcApplications`, `ModifyRedshiftIdcApplication`, `DeleteRedshiftIdcApplication`, the same actions for `Qev2IdcApplication`, `CreateTags`, `DeleteTags`             |
| Cluster parameter group | `CreateClusterParameterGroup`, `DescribeClusterParameterGroups`, `DescribeClusterParameters`, `ModifyClusterParameterGroup`, `ResetClusterParameterGroup`, `DeleteClusterParameterGroup`, `CreateTags`, `DeleteTags` |
| Cluster snapshot        | `CreateClusterSnapshot`, `CopyClusterSnapshot`, `DescribeClusterSnapshots`, `ModifyClusterSnapshot`, `DeleteClusterSnapshot`, `CreateTags`, `DeleteTags`                                                             |
| Audit logging           | `EnableLogging`, `DescribeLoggingStatus`, `DisableLogging`                                                                                                                                                           |
| Snapshot copy           | `EnableSnapshotCopy`, `DescribeClusters`, `ModifySnapshotCopyRetentionPeriod`, `DisableSnapshotCopy`                                                                                                                 |
