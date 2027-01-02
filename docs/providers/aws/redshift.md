# AWS Redshift

These resources manage a provisioned Redshift cluster and the settings around it, such as its subnet group, its schedules and its limits. [Redshift Serverless](./redshift-serverless.md) is a separate service.

> **Every resource on this page is Untested.** They only follow AWS's documentation, and no test of Notation runs them against AWS. Try them on a stage without production data first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) one, even with `--override-loss-protection`. You can still destroy them.

| Class                                                                        | Manages                                                  | Status       |
| :--------------------------------------------------------------------------- | :------------------------------------------------------- | :----------- |
| [`RedshiftCluster`](#cluster)                                                | A cluster and its databases                              | **Untested** |
| [`RedshiftClusterSubnetGroup`](#cluster-subnet-group)                        | The VPC subnets that a cluster can use                   | **Untested** |
| [`RedshiftClusterSecurityGroup`](#cluster-security-group)                    | A security group for clusters outside a VPC              | **Untested** |
| [`RedshiftEndpointAuthorization`](#endpoint-authorization)                   | Another account's access to a cluster                    | **Untested** |
| [`RedshiftEndpointAccess`](#endpoint-access)                                 | A Redshift-managed VPC endpoint                          | **Untested** |
| [`RedshiftSnapshotSchedule`](#snapshot-schedule)                             | When clusters take snapshots                             | **Untested** |
| [`RedshiftSnapshotCopyGrant`](#snapshot-copy-grant)                          | The KMS key that encrypts snapshots copied to a Region   | **Untested** |
| [`RedshiftScheduledAction`](#scheduled-action)                               | A scheduled pause, resume or resize                      | **Untested** |
| [`RedshiftUsageLimit`](#usage-limit)                                         | A limit on the use of a cluster feature                  | **Untested** |
| [`RedshiftEventSubscription`](#event-subscription)                           | Event notifications to an SNS topic                      | **Untested** |
| [`RedshiftAuthenticationProfile`](#authentication-profile)                   | Connection settings for database drivers                 | **Untested** |
| [`RedshiftHsmClientCertificate`](#hsm-client-certificate)                    | The certificate that a cluster uses to connect to an HSM | **Untested** |
| [`RedshiftIntegration`](#integration)                                        | A zero-ETL or S3 event integration                       | **Untested** |
| [`RedshiftIdcApplication`](#iam-identity-center-application)                 | The Redshift application in IAM Identity Center          | **Untested** |
| [`RedshiftQev2IdcApplication`](#query-editor-v2-identity-center-application) | The Query Editor v2 application in IAM Identity Center   | **Untested** |

There's no resource for an HSM configuration. Its partition password would be stored and shown as plain text, so create the configuration with another tool.

Redshift is an [optional service](./overview.md#optional-services), so install its package first:

```sh [Terminal]
@pm.add("@notation/blueprints-aws-redshift")
```

Import the classes from the path of the service, `@notation/aws/resources/redshift`.

## Changes and deletes

Where a resource has no parameter that you can change, or you change a fixed one, deploy refuses the change. Declare another resource with a new ID and name, then remove the old one.

Deploy never takes over a resource that it didn't create. It fails if the name already exists. Use lowercase names, because deploy also fails if AWS returns a name in another case.

**Only the delete of a [cluster](#cluster) deletes data.** The other deletes remove settings and access.

Only the integration and the two Identity Center applications have `Tags`, an object with a value for each key. The other resources don't manage tags.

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

**Destroying a cluster deletes its databases and its automated snapshots, without a final snapshot.** To keep the data, take a manual snapshot first. Deploy and [`notation destroy`](../../cli/destroy.md) ask you to approve the loss.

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

## Permissions

Deploy needs these actions of `redshift` for the resources that you declare:

| Resource               | Actions                                                                                                                                                                                                  |
| :--------------------- | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Cluster                | `CreateCluster`, `DescribeClusters`, `ModifyCluster`, `ModifyClusterIamRoles`, `ModifyClusterSnapshotSchedule`, `DeleteCluster`, and `iam:PassRole` for the roles                                        |
| Cluster subnet group   | `CreateClusterSubnetGroup`, `DescribeClusterSubnetGroups`, `ModifyClusterSubnetGroup`, `DeleteClusterSubnetGroup`                                                                                        |
| Cluster security group | `CreateClusterSecurityGroup`, `DescribeClusterSecurityGroups`, `DeleteClusterSecurityGroup`                                                                                                              |
| Endpoint authorization | `AuthorizeEndpointAccess`, `DescribeEndpointAuthorization`, `RevokeEndpointAccess`                                                                                                                       |
| Endpoint access        | `CreateEndpointAccess`, `DescribeEndpointAccess`, `ModifyEndpointAccess`, `DeleteEndpointAccess`, and the `ec2` actions for the VPC endpoint                                                             |
| Snapshot schedule      | `CreateSnapshotSchedule`, `DescribeSnapshotSchedules`, `ModifySnapshotSchedule`, `DeleteSnapshotSchedule`                                                                                                |
| Snapshot copy grant    | `CreateSnapshotCopyGrant`, `DescribeSnapshotCopyGrants`, `DeleteSnapshotCopyGrant`                                                                                                                       |
| Scheduled action       | `CreateScheduledAction`, `DescribeScheduledActions`, `ModifyScheduledAction`, `DeleteScheduledAction`, and `iam:PassRole`                                                                                |
| Usage limit            | `CreateUsageLimit`, `DescribeUsageLimits`, `ModifyUsageLimit`, `DeleteUsageLimit`                                                                                                                        |
| Event subscription     | `CreateEventSubscription`, `DescribeEventSubscriptions`, `ModifyEventSubscription`, `DeleteEventSubscription`                                                                                            |
| Authentication profile | `CreateAuthenticationProfile`, `DescribeAuthenticationProfiles`, `ModifyAuthenticationProfile`, `DeleteAuthenticationProfile`                                                                            |
| HSM client certificate | `CreateHsmClientCertificate`, `DescribeHsmClientCertificates`, `DeleteHsmClientCertificate`                                                                                                              |
| Integration            | `CreateIntegration`, `DescribeIntegrations`, `ModifyIntegration`, `DeleteIntegration`, `CreateTags`, `DeleteTags`                                                                                        |
| Identity Center apps   | `CreateRedshiftIdcApplication`, `DescribeRedshiftIdcApplications`, `ModifyRedshiftIdcApplication`, `DeleteRedshiftIdcApplication`, the same actions for `Qev2IdcApplication`, `CreateTags`, `DeleteTags` |
