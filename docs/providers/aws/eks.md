# AWS EKS

Amazon EKS runs Kubernetes clusters. These resources manage a cluster, who can use it, the software that AWS installs in it, and which pods run on Fargate.

> **These resources are Untested.** They only follow AWS's documentation. Try them on a cluster without production workloads first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) one of them, even with `--override-loss-protection`. You can still destroy them.

| Class | Manages | Status |
| :--- | :--- | :--- |
| [`EKSCluster`](#cluster) | The Kubernetes control plane | **Untested** |
| [`EKSAccessEntry`](#access-entry) | The access of an IAM role or user to the cluster | **Untested** |
| [`EKSAccessPolicyAssociation`](#access-policy) | The permissions of an access entry | **Untested** |
| [`EKSPodIdentityAssociation`](#pod-identity) | The IAM role of a Kubernetes service account | **Untested** |
| [`EKSAddon`](#add-on) | Software that AWS installs in the cluster | **Untested** |
| [`EKSFargateProfile`](#fargate-profile) | Which pods run on Fargate | **Untested** |
| [`EKSCertificateAuthority`](#certificate-authority) | The next certificate authority of the cluster | **Untested** |

EKS is an [optional service](./overview.md#optional-services), so install its package first:

```sh [Terminal]
@pm.add("@notation/blueprints-aws-eks")
```

Import the classes from `@notation/aws/resources/eks`. Every resource except the cluster needs `ClusterName`, which can't change. Deploy refuses every resource that already exists, except for a certificate authority, which is always a new one.

`Tags` is an object, such as `{ team: "shop" }`. Deploy removes a tag that isn't in your code. Certificate authorities and access policies have no tags.

## Cluster

`EKSCluster` is **Untested**, and deploy never replaces it. It makes the control plane, which is the Kubernetes API server and its database. The nodes that run your pods are separate, unless you turn on [Auto Mode](#auto-mode).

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
2. Delete the node groups and Fargate profiles.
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
| `EKSAccessEntry` | `CreateAccessEntry`, `DescribeAccessEntry`, `UpdateAccessEntry`, `DeleteAccessEntry` |
| `EKSAccessPolicyAssociation` | `AssociateAccessPolicy`, `ListAssociatedAccessPolicies`, `DisassociateAccessPolicy` |
| `EKSPodIdentityAssociation` | `CreatePodIdentityAssociation`, `DescribePodIdentityAssociation`, `ListPodIdentityAssociations`, `UpdatePodIdentityAssociation`, `DeletePodIdentityAssociation`, and `iam:PassRole` for its roles. A template also needs `iam:PassWorkloadIdentityTemplate` |
| `EKSAddon` | `CreateAddon`, `DescribeAddon`, `UpdateAddon`, `DeleteAddon`, and `iam:PassRole` for its roles |
| `EKSFargateProfile` | `CreateFargateProfile`, `DescribeFargateProfile`, `DeleteFargateProfile`, and `iam:PassRole` for its role |
| `EKSCertificateAuthority` | `CreateCertificateAuthority`, `DescribeCertificateAuthority`, `DeleteCertificateAuthority` |
| `Tags` | `TagResource`, `UntagResource` |
