# Amazon EMR

EMR runs Spark and other tools for big data on a cluster of EC2 instances. An EMR Studio is a website where your team writes notebooks and runs them on EMR.

> **These resources are Untested.** They only follow AWS's documentation. Try them on a stage without production users or data first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) one of them, even with `--override-loss-protection`. You can still destroy them.

| Class                  | Manages                 | Status       |
| :--------------------- | :---------------------- | :----------- |
| [`EMRCluster`](#cluster) | A cluster that runs until you remove it | **Untested** |
| [`EMRManagedScalingPolicy`](#scaling) | How many nodes EMR can add to a cluster | **Untested** |
| [`EMRSecurityConfiguration`](#security-configuration) | Encryption and sign-in settings for clusters | **Untested** |
| [`EMRStudio`](#studio) | A website for notebooks | **Untested** |

EMR is an [optional service](./overview.md#optional-services), so install its package first:

```sh [Terminal]
@pm.add("@notation/blueprints-aws-emr")
```

Import the classes from the path of the service, `@notation/aws/resources/emr`.

Notation doesn't manage the users and groups of a studio, or the steps of a cluster. For EMR on EKS, use [`emr-containers`](./emr-containers.md).

## Cluster

`EMRCluster` is **Untested**, and deploy never replaces it. This cluster has a primary node, which EMR calls `MASTER`, and two core nodes that store data and run Spark:

```ts [infra/analytics.ts]
import { EMRCluster } from "@notation/aws/resources/emr";

export const analytics = new EMRCluster("analytics", {
  config: {
    Name: "shop-analytics",
    ReleaseLabel: "emr-7.9.0",
    Applications: [{ Name: "Spark" }],
    JobFlowRole: "shop-emr-nodes", // ← the name of an instance profile
    ServiceRole: "arn:aws:iam::123456789012:role/shop-emr",
    LogUri: "s3://shop-logs/emr/",
    TerminationProtected: true,
    Instances: {
      Ec2SubnetId: "subnet-0a1b2c3d4e5f60718",
      InstanceGroups: [
        { InstanceRole: "MASTER", InstanceType: "m7g.xlarge", InstanceCount: 1 },
        { InstanceRole: "CORE", InstanceType: "m7g.xlarge", InstanceCount: 2 },
      ],
    },
  },
});
```

Deploy waits until the cluster is ready. The outputs are `Id`, `ClusterArn` and `MasterPublicDnsName`.

**The cluster runs, and costs money, until you remove it from your code.** It stays on when it has no steps. If someone changes that in EMR, deploy changes it back.

### What you can't set

**Some settings of EMR can hold passwords and keys, and Notation would store them as plain text.** Deploy refuses these:

- `Steps`. Send the steps to the cluster with the AWS CLI or from your application
- `Configurations`, of the cluster and of its instances
- `Args` of a bootstrap action, and `Args` and `AdditionalInfo` of an application. A bootstrap script can read its secrets from Secrets Manager instead
- `KerberosAttributes` and `AdditionalInfo`. A cluster therefore can't use a security configuration with Kerberos

You also can't set a custom automatic scaling policy, a policy that terminates an idle cluster, or the older settings that `ReleaseLabel` and `Instances` replace.

### Change a cluster

Deploy changes `TerminationProtected`, `UnhealthyNodeReplacement`, `StepConcurrencyLevel` and `Tags` while the cluster runs. **It refuses every other change**, because EMR can only make it with a new cluster. To change the number of nodes, use a [scaling policy](#scaling). To change something else, declare another cluster with its own name.

Deploy compares only those four settings with EMR. It doesn't notice if someone resizes the cluster.

`StepConcurrencyLevel` is how many steps can run at once. A change while steps run can affect what EMR does when one of them fails.

### When a cluster ends

**A terminated cluster has lost the data in HDFS, which is the storage on its nodes.** Keep data that you need in S3.

- With `TerminationProtected: true`, deploy refuses to delete the cluster, and never turns the protection off itself. Set it to `false` and deploy, then remove the cluster from your code.
- If the cluster terminates in another way, the next deploy starts a new one with the same settings.
- If the cluster fails to start, deploy stops with the reason. The next deploy starts a new one.

EMR accepts the same name twice, but deploy refuses a name that another running cluster has. If a create is interrupted, a cluster with the name might run without Notation knowing it. Terminate it in EMR, then deploy again.

### Cluster reference

| Parameter | Description |
| :--- | :--- |
| `Name`, `ReleaseLabel`, `JobFlowRole`, `ServiceRole` | Required. Can't change |
| `Instances` | Required. Either `InstanceGroups` or `InstanceFleets`, and the subnets, security groups and EC2 key. Can't change |
| `TerminationProtected` | Required. Whether EMR refuses to terminate the cluster |
| `UnhealthyNodeReplacement` | Whether EMR replaces core nodes that no longer work. Deploy refuses to remove it, so set it to `false` instead |
| `StepConcurrencyLevel` | How many steps can run at once, from 1 to 256. Default: `1` |
| `KeepJobFlowAliveWhenNoSteps` | Only `true`, which is the default |
| `Tags` | An object, such as `{ team: "data" }`. Deploy removes a tag that isn't in your code |
| `Applications`, `BootstrapActions` | What to install, and scripts in S3 that run on each node first. Can't change |
| `LogUri`, `LogEncryptionKmsKeyId`, `MonitoringConfiguration` | Where the logs go. Can't change |
| `SecurityConfiguration` | The name of a [security configuration](#security-configuration). Can't change |
| `CustomAmiId`, `OSReleaseLabel`, `RepoUpgradeOnBoot` | The operating system of the nodes. Can't change |
| `EbsRootVolumeSize`, `EbsRootVolumeIops`, `EbsRootVolumeThroughput` | The root disks of the nodes. Can't change |
| `ScaleDownBehavior`, `PlacementGroupConfigs`, `SessionEnabled` | Other settings of EMR. Can't change |

## Scaling

`EMRManagedScalingPolicy` is **Untested**. It lets EMR add and remove nodes as the work changes:

```ts [infra/analytics.ts]
import { EMRManagedScalingPolicy } from "@notation/aws/resources/emr";

export const scaling = new EMRManagedScalingPolicy("analytics:scaling", {
  config: {
    ClusterId: analytics.outputRef("Id"),
    ComputeLimits: {
      UnitType: "Instances",
      MinimumCapacityUnits: 2,
      MaximumCapacityUnits: 10,
    },
  },
});
```

`MaximumOnDemandCapacityUnits` and `MaximumCoreCapacityUnits` limit a part of the nodes. By default, they are the same as `MaximumCapacityUnits`. `ScalingStrategy: "ADVANCED"` lets you set `UtilizationPerformanceIndex`, from 1 to 100. AWS doesn't say how to remove these two again, so deploy refuses that. Set the strategy to `"DEFAULT"` instead.

Everything except `ClusterId` can change. Create fails if the cluster has a policy already. If someone sets one just before deploy does, deploy overwrites it. When you destroy the policy, the cluster keeps the nodes that it has.

**If deploy starts a new cluster because the old one ended, it refuses to move the policy to it.** Remove the policy from your code and deploy, then add it back and deploy again.

## Security configuration

`EMRSecurityConfiguration` is **Untested**, and deploy never replaces it. Clusters use these settings when they start. This one encrypts S3 data and turns off the first version of the instance metadata service:

```ts [infra/analytics.ts]
import { EMRSecurityConfiguration } from "@notation/aws/resources/emr";

export const security = new EMRSecurityConfiguration("analytics:security", {
  config: {
    Name: "shop-analytics",
    SecurityConfiguration: {
      EncryptionConfiguration: {
        EnableInTransitEncryption: false,
        EnableAtRestEncryption: true,
        AtRestEncryptionConfiguration: {
          S3EncryptionConfiguration: { EncryptionMode: "SSE-S3" },
        },
      },
      InstanceMetadataServiceConfiguration: {
        MinimumInstanceMetadataServiceVersion: 2,
        HttpPutResponseHopLimit: 1,
      },
    },
  },
});
```

Pass `security.outputRef("Name")` as `SecurityConfiguration` of a cluster.

Write the document as an object, not as a JSON string. Deploy takes `EncryptionConfiguration`, `AuthenticationConfiguration` for Kerberos, `AuthorizationConfiguration` with `EmrFsConfiguration`, and `InstanceMetadataServiceConfiguration`. **It refuses any other setting, so that a secret can't get into Notation's state.** You therefore can't use Lake Formation, Ranger or IAM Identity Center in it.

Neither parameter can change. To change the settings, declare another configuration with its own ID and name. Create fails if one has the name already.

Destroying a configuration doesn't delete data, but new clusters can't use it. AWS doesn't say whether EMR refuses to delete one that a cluster uses.

## Studio

`EMRStudio` is **Untested**.

```ts [infra/studio.ts]
import { EMRStudio } from "@notation/aws/resources/emr";

export const studio = new EMRStudio("studio", {
  config: {
    Name: "shop-studio",
    AuthMode: "IAM",
    VpcId: "vpc-0a1b2c3d4e5f60718",
    SubnetIds: ["subnet-0a1b2c3d4e5f60718"],
    ServiceRole: "arn:aws:iam::123456789012:role/emr-studio",
    WorkspaceSecurityGroupId: "sg-0a1b2c3d4e5f60718",
    EngineSecurityGroupId: "sg-1b2c3d4e5f6071829",
    DefaultS3Location: "s3://shop-notebooks/studio",
  },
});
```

The output `Url` is the address of the studio. Create the bucket first.

| Parameter                                                                   | Description                                                                                  |
| :-------------------------------------------------------------------------- | :------------------------------------------------------------------------------------------- |
| `Name`, `DefaultS3Location`                                                 | Required. Can change                                                                         |
| `SubnetIds`                                                                 | Required. You can add subnets of the same VPC. AWS asks for all earlier subnets in an update |
| `AuthMode`                                                                  | Required. `"IAM"` or `"SSO"`, which is IAM Identity Center. Can't change                     |
| `VpcId`, `ServiceRole`, `WorkspaceSecurityGroupId`, `EngineSecurityGroupId` | Required. Can't change                                                                       |
| `UserRole`                                                                  | The role of the users, only with `"SSO"`. Can't change                                       |
| `Description`, `EncryptionKeyArn`                                           | Can change. Deploy refuses to remove them, because AWS doesn't document how                  |
| `IdpAuthUrl`, `IdpRelayStateParameterName`                                  | The sign-in page of your identity provider. Can't change with Notation                       |
| `TrustedIdentityPropagationEnabled`, `IdcUserAssignment`, `IdcInstanceArn`  | Settings for IAM Identity Center. Can't change                                               |
| `Tags`                                                                      | An object, such as `{ team: "data" }`. Deploy removes a tag that isn't in your code          |

**Destroying a studio deletes its assignments of users and groups.** The workspaces and their files in S3 stay.

If someone deletes the studio in AWS, deploy can fail instead of creating it again, because AWS doesn't document the error for a missing studio.

## Permissions

Deploy needs these permissions of `elasticmapreduce`. A cluster and a studio also need `iam:PassRole` for the roles, and `AddTags` and `RemoveTags` for the tags.

| Class | Permissions |
| :--- | :--- |
| `EMRCluster` | `RunJobFlow`, `DescribeCluster`, `ListClusters`, `TerminateJobFlows`, `SetTerminationProtection`, `SetKeepJobFlowAliveWhenNoSteps`, `SetUnhealthyNodeReplacement`, `ModifyCluster` |
| `EMRManagedScalingPolicy` | `PutManagedScalingPolicy`, `GetManagedScalingPolicy`, `RemoveManagedScalingPolicy`, `DescribeCluster`, `ListClusters` |
| `EMRSecurityConfiguration` | `CreateSecurityConfiguration`, `ListSecurityConfigurations`, `DeleteSecurityConfiguration` |
| `EMRStudio` | `CreateStudio`, `DescribeStudio`, `UpdateStudio`, `DeleteStudio` |
