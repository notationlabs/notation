# AWS EKS

Amazon EKS runs Kubernetes clusters. These resources manage a cluster, its nodes, who can use it, the software that AWS installs in it, and which pods run on Fargate.

> **The resources marked Untested only follow AWS's documentation.** Try them on a cluster without production workloads first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) one of them, even with `--override-loss-protection`. You can still destroy them.

The cluster, the node group and the add-on were tested on AWS, but not an upgrade of the Kubernetes version. Auto Mode and launch templates are untested.

| Class | Manages | Status |
| :--- | :--- | :--- |
| [`EKSCluster`](#cluster) | The Kubernetes control plane | Tested |
| [`EKSNodegroup`](#node-group) | EC2 instances that run the pods | Tested |
| [`EKSIdentityProviderConfig`](#identity-provider) | Sign-in with an OpenID Connect provider | **Untested** |
| [`EKSAccessEntry`](#access-entry) | The access of an IAM role or user to the cluster | **Untested** |
| [`EKSAccessPolicyAssociation`](#access-policy) | The permissions of an access entry | **Untested** |
| [`EKSPodIdentityAssociation`](#pod-identity) | The IAM role of a Kubernetes service account | **Untested** |
| [`EKSAddon`](#add-on) | Software that AWS installs in the cluster | Tested |
| [`EKSFargateProfile`](#fargate-profile) | Which pods run on Fargate | **Untested** |
| [`EKSCertificateAuthority`](#certificate-authority) | The next certificate authority of the cluster | **Untested** |

EKS is an [optional service](./overview.md#optional-services), so install its package first:

```sh [Terminal]
@pm.add("@notation/blueprints-aws-eks")
```

Import the classes from `@notation/aws/resources/eks`. Every resource except the cluster needs `ClusterName`, which can't change. Deploy refuses every resource that already exists, except for a certificate authority, which is always a new one.

`Tags` is an object, such as `{ team: "shop" }`. Deploy removes a tag that isn't in your code. Certificate authorities and access policies have no tags.

## Cluster

Deploy never replaces `EKSCluster`. It makes the control plane, which is the Kubernetes API server and its database. Add a [node group](#node-group) or a [Fargate profile](#fargate-profile) to run pods, or turn on [Auto Mode](#auto-mode).

```ts [infra/cluster.ts]
import { EKSCluster } from "@notation/aws/resources/eks";

export const shop = new EKSCluster("shop", {
  config: {
    Name: "shop",
    Version: "1.33",
    RoleArn: "arn:aws:iam::123456789012:role/shop-cluster",
    ResourcesVpcConfig: {
      subnetIds: ["subnet-0123456789abcdef0", "subnet-0fedcba9876543210"],
      endpointPrivateAccess: true,
      endpointPublicAccess: false,
    },
    AccessConfig: { authenticationMode: "API" },
    DeletionProtection: true,
    EnabledLogTypes: ["api", "audit"],
  },
});
```

Pass `shop.outputRef("Name")` as the `ClusterName` of the other resources. The other outputs are `Arn`, `Endpoint`, `CertificateAuthorityData`, `ClusterSecurityGroupId`, `VpcId` and `OidcIssuer`.

**AWS opens the API server to the internet by default.** Set `endpointPublicAccess: false`, or limit it with `publicAccessCidrs`. The identity that creates the cluster becomes its administrator, unless you set `bootstrapClusterCreatorAdminPermissions: false` in `AccessConfig`.

### Update a cluster

Each kind of change is a separate update in EKS. Deploy makes one after another, and waits for each, for about 25 minutes in total. If that isn't enough, deploy again and it goes on. If EKS reports that an update failed, deploy stops with the reason.

**Deploy upgrades Kubernetes by one minor version at a time.** To go from 1.33 to 1.35, deploy 1.34 first. Update the nodes to the version of the cluster before each upgrade. Deploy ignores a newer version than the one in your code, because EKS can upgrade a cluster by itself. It never goes back to an older version.

Deploy refuses these changes, because EKS can't make them or because they can stop workloads:

- A change to `RoleArn`, `BootstrapSelfManagedAddons`, `serviceIpv4Cidr`, `ipFamily` or `bootstrapClusterCreatorAdminPermissions`
- A change or the removal of the KMS key in `EncryptionConfig`. You can add a key to a cluster without one
- An `authenticationMode` back from `API` to `API_AND_CONFIG_MAP`, or from there to `CONFIG_MAP`
- A `controlPlaneEgressMode` back from `CUSTOMER_ROUTED` to `AWS_MANAGED`
- The removal of a setting. EKS keeps its value, so set the value that you want instead

### Auto Mode

In Auto Mode, AWS also runs the nodes, storage and load balancers. Turn its three parts on together:

```ts [infra/cluster.ts]
ComputeConfig: {
  enabled: true,
  nodePools: ["general-purpose", "system"],
  nodeRoleArn: "arn:aws:iam::123456789012:role/shop-nodes",
},
StorageConfig: { blockStorage: { enabled: true } },
KubernetesNetworkConfig: { elasticLoadBalancing: { enabled: true } },
```

**Deploy doesn't turn off a part of Auto Mode or remove a node pool**, because that can stop the workloads on the nodes. Do it in EKS first, then change your code. The role of the nodes can't change while Auto Mode is on.

### Delete a cluster

**Deleting a cluster deletes everything that Kubernetes stores in it.** With `DeletionProtection: true`, deploy refuses to delete the cluster, and never turns the protection off itself. To delete the cluster:

1. Delete the Kubernetes services and ingresses that have a load balancer. Otherwise the load balancers stay in your account.
2. Delete the node groups and Fargate profiles. Deploy removes those in your code before the cluster.
3. Set `DeletionProtection` to `false` and deploy.
4. Remove the cluster from your code.

### Cluster reference

| Parameter | Description |
| :--- | :--- |
| `Name` | Required, fixed. At most 100 letters, digits, `-` and `_` |
| `Version` | Required. The Kubernetes version, such as `"1.33"` |
| `RoleArn` | Required, fixed. The IAM role of the control plane |
| `ResourcesVpcConfig` | Required. `subnetIds` in at least two Availability Zones, and optionally `securityGroupIds`, `endpointPublicAccess`, `endpointPrivateAccess`, `publicAccessCidrs` and `controlPlaneEgressMode` |
| `DeletionProtection` | Required. Whether EKS refuses to delete the cluster |
| `AccessConfig` | `authenticationMode` and `bootstrapClusterCreatorAdminPermissions` |
| `KubernetesNetworkConfig` | `serviceIpv4Cidr`, `ipFamily` and `elasticLoadBalancing` |
| `ComputeConfig`, `StorageConfig` | Two parts of Auto Mode |
| `EnabledLogTypes` | The logs to send to CloudWatch Logs: `"api"`, `"audit"`, `"authenticator"`, `"controllerManager"` and `"scheduler"` |
| `EncryptionConfig` | `[{ resources: ["secrets"], provider: { keyArn } }]` with the ARN of a KMS key |
| `BootstrapSelfManagedAddons` | Fixed. `false` leaves out the default networking add-ons |
| `UpgradePolicy` | `supportType`, `"STANDARD"` or `"EXTENDED"` |
| `ZonalShiftConfig` | `enabled`, to move traffic away from a failing Availability Zone |
| `RemoteNetworkConfig` | The networks of hybrid nodes. Two empty lists remove them |
| `ControlPlaneScalingConfig` | `tier`, the size of the control plane |
| `KubeApiServerConfig`, `KubeSchedulerConfig`, `KubeControllerManagerConfig` | Settings of the Kubernetes components |
| `Tags` | The tags as an object |

Notation can't make a local cluster on an Outpost.

## Node group

Deploy never replaces `EKSNodegroup`. It runs EC2 instances as nodes of the cluster, and EKS installs and updates them:

```ts [infra/cluster.ts]
import { EKSNodegroup } from "@notation/aws/resources/eks";

export const workers = new EKSNodegroup("shop:workers", {
  config: {
    ClusterName: shop.outputRef("Name"),
    NodegroupName: "workers",
    NodeRole: "arn:aws:iam::123456789012:role/shop-nodes",
    Subnets: ["subnet-0123456789abcdef0", "subnet-0fedcba9876543210"],
    ScalingConfig: { minSize: 2, maxSize: 6 },
    InstanceTypes: ["m7g.large"],
    AmiType: "AL2023_ARM_64_STANDARD",
    Labels: { pool: "workers" },
    UpdateConfig: { maxUnavailable: 1 },
  },
});
```

The outputs are `NodegroupArn`, `AutoScalingGroupNames` and `RemoteAccessSecurityGroupId`. If EKS reports a problem with a running group, such as a missing IAM permission, deploy doesn't fail. Check the health of the group in EKS.

### Number of nodes

Cluster Autoscaler also changes the number of nodes, so deploy leaves the live number alone. It only changes the number when you change `desiredSize`, or when you move `minSize` or `maxSize` past it. Without `desiredSize`, a new group starts with `minSize` nodes.

**EKS can stop nodes without regard to Pod disruption budgets when you lower the number.** So deploy refuses to remove nodes that something else added. It tells you the live number, which you can put in your code first.

### Update the nodes

A change of `Version`, `ReleaseVersion` or the version of `LaunchTemplate` replaces the nodes one after another, and **the data on their disks is lost**. EKS moves the pods first. If a Pod disruption budget blocks that, the update fails, because deploy never forces it.

- **Upgrade the cluster first.** The nodes can't have a newer version than the cluster.
- **Change `Version` and `ReleaseVersion` together** if you set both. With `Version` alone, EKS takes its newest AMI for that version.
- **Deploy never goes back to an older version**, and ignores a newer one than in your code.
- **Deploy waits for about 25 minutes.** If a large group takes longer, check the update in EKS, and deploy again when it is done.

To use a launch template, refer to its default version. Each change of the [template](./ec2.md#launch-template) then also updates the nodes:

```ts [infra/cluster.ts]
LaunchTemplate: {
  id: template.outputRef("LaunchTemplateId"),
  version: template.outputRef("DefaultVersion"),
},
```

If the template has an AMI of your own, leave out `Version` and `ReleaseVersion`.

Deploy refuses these changes:

- A change to a fixed parameter in the table below. Declare a second group, move the pods to it, and then remove the first one. Deploy doesn't notice if a fixed parameter differs in AWS
- Another launch template, or the removal of one
- The removal of a member of `UpdateConfig`, `NodeRepairConfig` or `WarmPoolConfig`, because AWS doesn't document what it does. You can swap a count for its percentage, but check the result in EKS

### Delete a node group

**When you remove a node group, EKS stops its nodes, and the data on their disks is lost.** Pods move only if other nodes have room for them.

If it is the last managed group that uses its node role, nodes of your own with the same role can lose access to the cluster. Give that role an access entry first.

### Node group reference

| Parameter | Description |
| :--- | :--- |
| `ClusterName`, `NodegroupName` | Required, fixed |
| `NodeRole` | Required, fixed. The ARN of the IAM role of the nodes |
| `Subnets` | Required, fixed |
| `ScalingConfig` | Required. `minSize`, `maxSize` and optionally `desiredSize` |
| `InstanceTypes`, `AmiType`, `CapacityType` | Fixed. The instances, their AMI, and `"ON_DEMAND"`, `"SPOT"` or `"CAPACITY_BLOCK"` |
| `DiskSize` | Fixed. The size of the root disk in GiB. Not with a launch template |
| `RemoteAccess` | Fixed. SSH with the key `ec2SshKey` from `sourceSecurityGroups`. Both are required, because EKS would otherwise open SSH to the internet. Not with a launch template |
| `Version`, `ReleaseVersion` | The Kubernetes version, such as `"1.33"`, and the version of the AMI |
| `LaunchTemplate` | Either `id` or `name`, and the number of the `version` |
| `Labels`, `Taints` | The complete labels and taints of the nodes. Deploy removes the others that EKS has for the group |
| `UpdateConfig` | Either `maxUnavailable` or `maxUnavailablePercentage`, and optionally `updateStrategy` |
| `NodeRepairConfig` | `enabled`, to replace unhealthy nodes, and its limits |
| `WarmPoolConfig` | `enabled`, to keep stopped instances ready, and the size of the pool |
| `Tags` | The tags as an object |

## Identity provider

`EKSIdentityProviderConfig` is **Untested**, and deploy never replaces it. It lets people sign in to the cluster with an OpenID Connect (OIDC) provider, such as Okta or Keycloak, instead of IAM:

```ts [infra/cluster.ts]
import { EKSIdentityProviderConfig } from "@notation/aws/resources/eks";

export const staff = new EKSIdentityProviderConfig("shop:staff", {
  config: {
    ClusterName: shop.outputRef("Name"),
    IdentityProviderConfigName: "staff",
    IssuerUrl: "https://login.shop.example",
    ClientId: "kubernetes",
    UsernameClaim: "email",
    GroupsClaim: "groups",
    GroupsPrefix: "staff:",
  },
});
```

The provider only says who someone is. Give the groups, such as `staff:developers`, permissions with role bindings in the cluster. EKS must be able to reach `IssuerUrl` over the internet.

| Parameter | Description |
| :--- | :--- |
| `ClusterName`, `IdentityProviderConfigName` | Required |
| `IssuerUrl` | Required. The `https` address of the provider. Each provider of a cluster needs another one |
| `ClientId` | Required. The client ID that the tokens are for |
| `UsernameClaim`, `GroupsClaim` | The claims of the token with the user name and the groups |
| `UsernamePrefix`, `GroupsPrefix` | What Kubernetes puts before the names |
| `RequiredClaims` | Claims that a token must have, with their values |
| `Tags` | The tags as an object |

The output is `IdentityProviderConfigArn`.

**Only `Tags` can change**, and deploy doesn't notice if other settings differ in AWS. To change them, remove the resource and deploy, then declare it again. Nobody can sign in with the provider in between.

**When you remove the provider, its users lose their access to the cluster.** Keep an access entry for an IAM role, so that you can still get in. EKS can take many minutes to add or remove a provider.

## Access entry

An access entry lets an IAM role or user sign in to the cluster, and puts it in Kubernetes groups:

```ts [infra/cluster.ts]
import { EKSAccessEntry } from "@notation/aws/resources/eks";

export const developers = new EKSAccessEntry("shop:developers", {
  config: {
    ClusterName: "shop",
    PrincipalArn: "arn:aws:iam::123456789012:role/developers",
    Username: "developers:{{SessionName}}",
    KubernetesGroups: ["developers"],
  },
});
```

The groups get their permissions from role bindings in the cluster. EKS doesn't check that a binding exists. The cluster must use the authentication mode `API` or `API_AND_CONFIG_MAP`.

`Username` and `KubernetesGroups` are required, because AWS doesn't document how an update clears them. Use `[]` for no groups. A `Username` can't start with `system:`, `eks:`, `aws:`, `amazon:` or `iam:`.

Leave out `Type`, so that the entry is a standard one for people and apps. The other types are for nodes, and EKS chooses their user names and permissions.

If you delete an IAM role and create it again with the same name, the entry no longer works. Delete the entry in AWS too, and the next deploy creates it again.

**When you remove the entry, the role or user loses this access to the cluster.** Keep another way in before you remove your own.

## Access policy

AWS has ready-made sets of Kubernetes permissions, which it calls access policies. This gives one of them to the access entry, but only in the namespace `shop`:

```ts [infra/cluster.ts]
import { EKSAccessPolicyAssociation } from "@notation/aws/resources/eks";

export const developersEdit = new EKSAccessPolicyAssociation(
  "shop:developers-edit",
  {
    config: {
      ClusterName: "shop",
      PrincipalArn: developers.outputRef("PrincipalArn"),
      PolicyArn:
        "arn:aws:eks::aws:cluster-access-policy/AmazonEKSEditPolicy",
      AccessScope: { type: "namespace", namespaces: ["shop"] },
    },
  },
);
```

Use `AccessScope: { type: "cluster" }` for the whole cluster. EKS doesn't check that the namespaces exist. It accepts access policies only for standard entries.

Deploy changes `AccessScope` in place. `PrincipalArn` and `PolicyArn` can't change. An entry can have several policies, which add up, and deploy changes only its own.

If someone else gives the entry the same policy just before deploy does, deploy overwrites its scope, and a later destroy removes it. **Destroying the resource takes these permissions away.**

## Pod identity

A pod runs as a Kubernetes service account. This gives the pods of the service account `checkout` an IAM role, so that they can call AWS:

```ts [infra/cluster.ts]
import { EKSPodIdentityAssociation } from "@notation/aws/resources/eks";

export const checkout = new EKSPodIdentityAssociation("shop:checkout", {
  config: {
    ClusterName: "shop",
    Namespace: "shop",
    ServiceAccount: "checkout",
    RoleArn: "arn:aws:iam::123456789012:role/checkout",
  },
});
```

The role must trust `pods.eks.amazonaws.com`. A service account can have one association, and `Namespace` and `ServiceAccount` can't change. Manage the association of an add-on with the [add-on](#add-on) instead.

| Parameter | Description |
| :--- | :--- |
| `RoleArn` | Required. The role, in the account of the cluster |
| `TargetRoleArn` | A second role that the first one assumes, such as one in another account |
| `Policy` | An IAM policy as a JSON text, which limits the role further. Needs `DisableSessionTags: true` |
| `DisableSessionTags` | Whether EKS leaves out its session tags |
| `WorkloadIdentityConfig` | The settings of AWS Workload Identity |
| `Tags` | The tags as an object |

- **Deploy refuses to remove `TargetRoleArn`, `Policy`, `DisableSessionTags` or `WorkloadIdentityConfig`**, because AWS doesn't document how. To turn a setting off, give it another value or change it in AWS.
- **Always set all three members of `WorkloadIdentityConfig`.** AWS keeps the old value of a member that you leave out. To turn it off, use `{ enabled: false, templateArn: "", providerArn: "" }`.
- **Changes take effect after some seconds**, and a pod can keep its old credentials until they expire.
- **If someone else creates an association for the same service account just before deploy does**, deploy can take it over, and a later destroy removes it.

**An update can undo a limit that someone set in the console.** An update sends the roles and the `Policy` in your code, unless only `Tags` change, so it replaces a stricter `Policy` or another role that someone set. If you also changed the code of the resource, plan doesn't show this. See [Changes that an update can undo](../../core/reconciliation.md#changes-that-an-update-can-undo).

**When you remove the association, the pods lose the role.**

## Add-on

An add-on is software that runs in the cluster and that AWS packages, such as its DNS server or a storage driver:

```ts [infra/cluster.ts]
import { EKSAddon } from "@notation/aws/resources/eks";

export const storage = new EKSAddon("shop:efs-driver", {
  config: {
    ClusterName: "shop",
    AddonName: "aws-efs-csi-driver",
    AddonVersion: "<version for your cluster>",
    PodIdentityAssociations: [
      {
        serviceAccount: "efs-csi-controller-sa",
        roleArn: "arn:aws:iam::123456789012:role/efs-driver",
      },
    ],
  },
});
```

To list the versions for your cluster, run `aws eks describe-addon-versions --addon-name aws-efs-csi-driver --kubernetes-version <version>`.

| Parameter | Description |
| :--- | :--- |
| `AddonName`, `AddonVersion` | Required. Only the version can change |
| `PodIdentityAssociations` | The IAM roles of the add-on's service accounts |
| `ServiceAccountRoleArn` | The older way to give the add-on an IAM role |
| `ConfigurationValues` | The settings of the add-on as a JSON text |
| `NamespaceConfig` | The Kubernetes `namespace` of the add-on. Can't change |
| `Tags` | The tags as an object |

- **An update writes all settings of the add-on.** It removes the associations and resets the configuration values that aren't in your code.
- **Deploy can't see changes to the associations** that someone made outside your code.
- **Check the role in AWS after you remove `ServiceAccountRoleArn`.** AWS doesn't document whether the update removes it. If each deploy plans the same change, AWS kept the role.
- **Deploy never overwrites software that was installed in another way.** If the add-on conflicts with it, EKS refuses the change. Solve the conflict in AWS.

**When you remove an add-on, EKS deletes its software from the cluster.** Pods that depend on it, such as on DNS or storage, can then fail.

## Fargate profile

A Fargate profile selects pods by their namespace and labels, and runs them without servers of your own:

```ts [infra/cluster.ts]
import { EKSFargateProfile } from "@notation/aws/resources/eks";

export const jobs = new EKSFargateProfile("shop:jobs", {
  config: {
    ClusterName: "shop",
    FargateProfileName: "jobs",
    PodExecutionRoleArn: "arn:aws:iam::123456789012:role/shop-pods",
    Subnets: ["subnet-0123456789abcdef0"],
    Selectors: [{ namespace: "jobs", labels: { compute: "fargate" } }],
  },
});
```

The subnets must be private. A pod runs on the profile if it matches one of the selectors, with its namespace and all of its labels.

Only `Tags` can change, and deploy doesn't notice if other settings differ from your code. To change them, declare a profile with a new resource ID and name, deploy, and then remove the old one.

**When you remove a profile, EKS deletes the pods that run on it.** They start again elsewhere if they match another profile or the cluster has nodes for them. EKS deletes only one profile of a cluster at a time. If it refuses the others, run the command again.

## Certificate authority

Each cluster has a certificate authority (CA), which signs the certificates that its parts trust. This adds the next CA to the cluster, so that everything can trust it before it signs:

```ts [infra/cluster.ts]
import { EKSCertificateAuthority } from "@notation/aws/resources/eks";

export const nextCa = new EKSCertificateAuthority("shop:ca-2", {
  config: { ClusterName: "shop" },
});
```

**Deploy never activates the CA**, so the current one continues to sign. First make sure that your nodes and clients trust the new CA. Then activate it in the AWS console or with the AWS CLI. If you don't, EKS activates it by itself before the old CA expires. The output `CertificateAuthorityId` is its ID.

A cluster can have two CAs. EKS refuses to delete the one that signs, so after the activation you can't remove this resource with deploy.

## AWS permissions

The identity that deploys needs these actions of `eks`:

| Used for | Actions |
| :--- | :--- |
| `EKSCluster` | `CreateCluster`, `DescribeCluster`, `UpdateClusterConfig`, `UpdateClusterVersion`, `AssociateEncryptionConfig`, `DescribeUpdate`, `DeleteCluster`, `CreateAccessEntry`, and `iam:PassRole` for its roles |
| `EKSNodegroup` | `CreateNodegroup`, `DescribeNodegroup`, `UpdateNodegroupConfig`, `UpdateNodegroupVersion`, `DescribeUpdate`, `DeleteNodegroup`, and `iam:PassRole` for the node role. |
| `EKSIdentityProviderConfig` | `AssociateIdentityProviderConfig`, `DescribeIdentityProviderConfig`, `DisassociateIdentityProviderConfig`, `DescribeUpdate` |
| `EKSAccessEntry` | `CreateAccessEntry`, `DescribeAccessEntry`, `UpdateAccessEntry`, `DeleteAccessEntry` |
| `EKSAccessPolicyAssociation` | `AssociateAccessPolicy`, `ListAssociatedAccessPolicies`, `DisassociateAccessPolicy` |
| `EKSPodIdentityAssociation` | `CreatePodIdentityAssociation`, `DescribePodIdentityAssociation`, `ListPodIdentityAssociations`, `UpdatePodIdentityAssociation`, `DeletePodIdentityAssociation`, and `iam:PassRole` for its roles. A template also needs `iam:PassWorkloadIdentityTemplate` |
| `EKSAddon` | `CreateAddon`, `DescribeAddon`, `UpdateAddon`, `DeleteAddon`, and `iam:PassRole` for its roles |
| `EKSFargateProfile` | `CreateFargateProfile`, `DescribeFargateProfile`, `DeleteFargateProfile`, and `iam:PassRole` for its role |
| `EKSCertificateAuthority` | `CreateCertificateAuthority`, `DescribeCertificateAuthority`, `DeleteCertificateAuthority` |
| `Tags` | `TagResource`, `UntagResource` |
