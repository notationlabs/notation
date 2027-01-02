# Amazon EMR on EKS

Amazon EMR on EKS runs Apache Spark jobs on a Kubernetes cluster that you already have in Amazon EKS. Notation manages the link between EMR and the cluster, its security settings, and endpoints for notebooks.

> **These resources are Untested.** They only follow AWS's documentation. Try them on a stage without production traffic first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) one of them, even with `--override-loss-protection`. You can still change them in place or destroy them.

| Class                                                           | Manages                                                | Status       |
| :-------------------------------------------------------------- | :----------------------------------------------------- | :----------- |
| [`EMRContainersVirtualCluster`](#virtual-cluster)               | The link between EMR and a namespace of an EKS cluster | **Untested** |
| [`EMRContainersSecurityConfiguration`](#security-configuration) | Settings for access and encryption                     | **Untested** |
| [`EMRContainersManagedEndpoint`](#managed-endpoint)             | An endpoint that notebooks run Spark on                | **Untested** |

EMR on EKS is an [optional service](./overview.md#optional-services), so install its package first:

```sh [Terminal]
@pm.add("@notation/blueprints-aws-emr-containers")
```

Import the classes from the path of the service, `@notation/aws/resources/emr-containers`.

Notation has no resource for job templates. The Spark settings of a template can hold passwords, which the state would store as plain text.

## Virtual cluster

A virtual cluster registers a namespace of an EKS cluster with EMR. It has no compute of its own:

```ts [infra/spark.ts]
import { EMRContainersVirtualCluster } from "@notation/aws/resources/emr-containers";

export const spark = new EMRContainersVirtualCluster("spark", {
  config: {
    VirtualClusterName: "shop-spark",
    ContainerProvider: {
      type: "EKS",
      id: "shop", // <- the name of the EKS cluster
      info: { eksInfo: { namespace: "spark" } },
    },
    SchedulerConfiguration: { maxConcurrentJobRuns: 10 },
  },
});
```

Give EMR access to the namespace first. Deploy waits until the virtual cluster is running, and until a deleted one is gone. The output `Arn` is its ARN.

`VirtualClusterName` and `ContainerProvider` are required. `SecurityConfigurationId` and `SessionEnabled` are optional. **Only `SchedulerConfiguration` and `Tags` can change.** Deploy fails if the name already exists.

Destroying a virtual cluster leaves the EKS cluster and its namespace in place. Delete its managed endpoints and stop its jobs first.

## Security configuration

A security configuration holds settings that several virtual clusters can share. This one sets the encryption of Spark with certificates from Secrets Manager:

```ts [infra/spark.ts]
import { EMRContainersSecurityConfiguration } from "@notation/aws/resources/emr-containers";

export const security = new EMRContainersSecurityConfiguration("security", {
  config: {
    SecurityConfigurationName: "shop-spark",
    SecurityConfigurationData: {
      authorizationConfiguration: {
        encryptionConfiguration: {
          inTransitEncryptionConfiguration: {
            tlsCertificateConfiguration: {
              certificateProviderType: "PEM",
              publicCertificateSecretArn:
                "arn:aws:secretsmanager:eu-west-1:111122223333:secret:spark-public-AbCdEf",
              privateCertificateSecretArn:
                "arn:aws:secretsmanager:eu-west-1:111122223333:secret:spark-private-AbCdEf",
            },
          },
        },
      },
    },
  },
});
```

`SecurityConfigurationData` can also set up Lake Formation, and sign-in with IAM Identity Center or a system role. Pass the output `SecurityConfigurationId` to a virtual cluster.

**Only `Tags` can change.** For other settings, declare another security configuration with a new ID and name.

## Managed endpoint

A managed endpoint lets notebooks in EMR Studio run Spark on a virtual cluster:

```ts [infra/spark.ts]
import { EMRContainersManagedEndpoint } from "@notation/aws/resources/emr-containers";

export const notebooks = new EMRContainersManagedEndpoint("notebooks", {
  config: {
    VirtualClusterId: spark.outputRef("VirtualClusterId"),
    ManagedEndpointName: "notebooks",
    Type: "JUPYTER_ENTERPRISE_GATEWAY",
    ReleaseLabel: "emr-7.5.0-latest",
    ExecutionRoleArn: "arn:aws:iam::111122223333:role/emr-notebooks",
  },
});
```

These five parameters are required. `CertificateArn`, `SessionIdleTimeoutInMinutes` and the `monitoringConfiguration` of `ConfigurationOverrides` are optional. **Only `Tags` can change.** Deploy waits until the endpoint is active. Its outputs are `Arn` and `ServerUrl`.

**Notation refuses `applicationConfiguration` in `ConfigurationOverrides`.** Its properties can hold passwords, which the state would store as plain text.

## After an interrupted create

AWS gives these resources their IDs. If a deploy stops while it creates one, AWS might have made it although Notation has no record of it. Look for it in the EMR console before you deploy again, and delete it if it is yours.

## Permissions

Deploy needs these permissions of `emr-containers`:

| Resource                   | Permissions                                                                                                                                                                              |
| :------------------------- | :--------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Virtual cluster            | `CreateVirtualCluster`, `DescribeVirtualCluster`, `UpdateVirtualCluster` and `DeleteVirtualCluster`                                                                                      |
| Security configuration     | `CreateSecurityConfiguration`, `DescribeSecurityConfiguration` and `DeleteSecurityConfiguration`                                                                                         |
| Managed endpoint           | `CreateManagedEndpoint`, `DescribeManagedEndpoint` and `DeleteManagedEndpoint`, with `iam:PassRole` for the role, and the `ec2` permissions to create, change and delete security groups |
| Every resource with `Tags` | `TagResource` and `UntagResource`                                                                                                                                                        |
