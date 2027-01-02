# Amazon MSK

Amazon Managed Streaming for Apache Kafka (MSK) runs Kafka clusters. Notation manages the clusters and their topics, who can sign in, and private connections from other networks.

> **The resources marked Untested only follow AWS's documentation.** Try them on a test account first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) one of them, even with `--override-loss-protection`. You can still destroy them.

The cluster, the topic and the cluster policy were tested on AWS with two provisioned brokers and sign-in with IAM. Serverless clusters, Express brokers and an upgrade of Kafka are untested.

| Class                                   | Manages                                                   | Status       |
| :-------------------------------------- | :-------------------------------------------------------- | :----------- |
| [`KafkaCluster`](#cluster) | A cluster, with brokers that you choose or serverless | Tested |
| [`KafkaTopic`](#topic) | A topic of a cluster | Tested |
| [`KafkaScramSecretAssociation`](#sign-in-with-a-password) | The secrets with the user names and passwords that clients use | **Untested** |
| [`KafkaClusterPolicy`](#cluster-policy) | Which other accounts and services can connect to a cluster | Tested |
| [`KafkaVpcConnection`](#vpc-connection) | A private connection from a VPC to a cluster              | **Untested** |
| [`KafkaAssessment`](#assessment)        | A report on whether a cluster can move to Express brokers | **Untested** |

MSK is an [optional service](./overview.md#optional-services), so install its package first:

```sh [Terminal]
@pm.add("@notation/blueprints-aws-kafka")
```

Import the classes from the path of the service, `@notation/aws/resources/kafka`.

A **fixed** parameter can't change after the resource is created. Deploy refuses the change, and can't see one that was made outside your code.

## Cluster

Deploy never replaces `KafkaCluster`. A **broker** is a server that stores messages. This cluster has one broker in each of two Availability Zones, and clients sign in with IAM:

```ts [infra/events.ts]
import { KafkaCluster } from "@notation/aws/resources/kafka";

export const events = new KafkaCluster("events", {
  config: {
    ClusterName: "shop-events",
    KafkaVersion: "3.8.x",
    NumberOfBrokerNodes: 2,
    BrokerNodeGroupInfo: {
      InstanceType: "kafka.m7g.large",
      ClientSubnets: ["subnet-0123456789abcdef0", "subnet-0fedcba9876543210"],
      SecurityGroups: ["sg-0123456789abcdef0"],
      StorageInfo: { EbsStorageInfo: { VolumeSize: 100 } },
    },
    ClientAuthentication: {
      Sasl: { Iam: { Enabled: true }, Scram: { Enabled: false } },
      Tls: { Enabled: false },
      Unauthenticated: { Enabled: false },
    },
    EncryptionInfo: { EncryptionInTransit: { ClientBroker: "TLS" } },
  },
});
```

Set every way to sign in to `true` or `false`. Deploy then turns one off again that someone else turned on.

The outputs are `ClusterArn`, `ZookeeperConnectString` and `ZookeeperConnectStringTls`. Notation can't return the addresses of the brokers, so copy them from **View client information** in the MSK console.

A **serverless** cluster has no brokers to choose. It takes only this, the name and `Tags`, and only the tags can change:

```ts [infra/events.ts]
export const clicks = new KafkaCluster("clicks", {
  config: {
    ClusterName: "shop-clicks",
    Serverless: {
      VpcConfigs: [
        {
          SubnetIds: ["subnet-0123456789abcdef0", "subnet-0fedcba9876543210"],
          SecurityGroupIds: ["sg-0123456789abcdef0"],
        },
      ],
      ClientAuthentication: { Sasl: { Iam: { Enabled: true } } },
    },
  },
});
```

Deploy refuses to create a cluster with a name that another cluster has. If a create is interrupted, the cluster might exist without Notation knowing it. MSK then refuses the name. Delete that cluster in MSK before you deploy again.

### Update a cluster

Each kind of change is a separate operation in MSK. Deploy makes one after another, and waits for each. It waits about 25 minutes in total, and an operation can take longer. If deploy stops waiting, deploy again and it goes on. If MSK reports that an operation failed, deploy stops with the reason.

Deploy refuses these changes, because MSK can't make them or because they can lose messages:

- A change to `ClusterName`, `Serverless`, `ClientSubnets`, `SecurityGroups`, `BrokerAZDistribution`, `EncryptionAtRest` or `InCluster`
- Fewer brokers. Move the partitions and remove the brokers in MSK first
- Smaller disks, or an earlier version of Kafka
- `StorageMode` from `TIERED` back to `LOCAL`
- `NetworkType` from `DUAL` back to `IPV4`
- A change between Standard and Express brokers, which are instance types that start with `kafka.` and `express.`
- The removal of a setting, except for `Tags`, and for `ConnectivityInfo` if it has only `PublicAccess`. Set the value that you want instead

Deploy accepts larger disks and a newer Kafka version than your code has, because MSK can change both by itself. It can't see a change to a fixed parameter.

**AWS doesn't say whether an operation resets the settings that it leaves out.** Deploy sends the current values of the related settings with each one. For example, a change to `LoggingInfo` also sends the monitoring settings.

### Access from other networks

`ConnectivityInfo` opens a cluster to the internet or to other VPCs. MSK can only do this to a cluster that exists, so deploy the cluster first, then add it:

```ts [infra/events.ts]
ConnectivityInfo: {
  PublicAccess: { Type: "DISABLED" }, // ← "SERVICE_PROVIDED_EIPS" opens the cluster to the internet
  VpcConnectivity: {
    ClientAuthentication: {
      Sasl: { Iam: { Enabled: true }, Scram: { Enabled: false } },
      Tls: { Enabled: false },
    },
  },
},
```

**Without `ConnectivityInfo`, deploy keeps the cluster closed to the internet**, also when someone else opened it.

### Delete a cluster

**Deleting a cluster deletes its topics and all their messages.** MSK has no backups and no deletion protection. Copy the messages that you need first.

### Cluster reference

Serverless clusters take only `ClusterName`, `Serverless` and `Tags`.

| Parameter | Description |
| :--- | :--- |
| `ClusterName` | Required, fixed. At most 64 characters |
| `BrokerNodeGroupInfo` | Required. `InstanceType`, `ClientSubnets`, and optionally `SecurityGroups`, `BrokerAZDistribution` and `StorageInfo` with the size of the disks in GiB. MSK grows them by at least 10 GiB, and at most once in six hours |
| `NumberOfBrokerNodes` | Required. A multiple of the number of Availability Zones |
| `KafkaVersion` | Required. Such as `"3.8.x"` |
| `ClientAuthentication` | Required. How clients sign in. `Tls` needs `CertificateAuthorityArnList` when it is on |
| `EncryptionInfo` | Required. `ClientBroker` is `"TLS"`, `"TLS_PLAINTEXT"` or `"PLAINTEXT"`. `InCluster` and `EncryptionAtRest` are fixed |
| `ConfigurationInfo` | The ARN and revision of an MSK configuration |
| `ConnectivityInfo` | Access from the internet and other VPCs, and `NetworkType` |
| `EnhancedMonitoring`, `OpenMonitoring` | Metrics in CloudWatch, and for Prometheus |
| `LoggingInfo` | Where the logs of the brokers go |
| `StorageMode` | `"TIERED"` moves older messages to cheaper storage |
| `Rebalancing` | `Status`, `"ACTIVE"` or `"PAUSED"`, for Express brokers |
| `Tags` | The tags as an object |

Notation can't set `ZookeeperAccess`, `ZoneIds`, or the connectivity of a serverless cluster.

## Topic

Deploy never replaces `KafkaTopic`. The cluster must have brokers that you choose, and run Kafka 3.6.0 or later:

```ts [infra/events.ts]
import { KafkaTopic } from "@notation/aws/resources/kafka";

export const orderEvents = new KafkaTopic("events:orders", {
  config: {
    ClusterArn: events.outputRef("ClusterArn"),
    TopicName: "orders",
    PartitionCount: 6,
    ReplicationFactor: 2, // ← how many brokers have a copy of each message
  },
});
```

All four are required, and only `PartitionCount` can change. It can only grow, because Kafka can't remove a partition. New messages with the same key can then go to another partition than earlier ones.

`Configs` holds the settings of the topic as a Base64 string, and is fixed too. AWS doesn't document the text inside it. Change the settings with Kafka's own tools instead. Deploy leaves them alone, and doesn't see changes to `Configs` or `ReplicationFactor`.

MSK can show a change to a topic about a minute late, so deploy waits for it.

**Destroying a topic deletes its messages.** Deploy refuses to take over a topic that exists.

## Sign in with a password

`KafkaScramSecretAssociation` is **Untested**. With SASL/SCRAM, clients sign in with a user name and a password that you keep in Secrets Manager. First turn on `Scram` in `ClientAuthentication` of the cluster. Then list the secrets:

```ts [infra/events.ts]
import { KafkaScramSecretAssociation } from "@notation/aws/resources/kafka";

export const users = new KafkaScramSecretAssociation("events:users", {
  config: {
    ClusterArn: events.outputRef("ClusterArn"),
    SecretArnList: [
      "arn:aws:secretsmanager:eu-west-1:123456789012:secret:AmazonMSK_shop-AbCdEf",
    ],
  },
});
```

Notation handles only the ARNs, and never reads the passwords. The name of a secret must start with `AmazonMSK_`. Encrypt the secret with a KMS key of your own, because MSK refuses the default key.

**The list is the whole list of the cluster.** Deploy takes away the access of a secret that isn't in it, also if someone else added it. It adds new secrets before it removes old ones. Create fails if the cluster has a secret already.

If MSK refuses one of the secrets in a create, deploy removes the others again. If it refuses one in an update, deploy keeps the old ones and stops.

Destroying the resource takes away the access of the secrets in the list. The secrets themselves stay.

## Cluster policy

`KafkaClusterPolicy` is **Untested**. It lets another account make a private connection to the cluster:

```ts [infra/events.ts]
import { KafkaClusterPolicy } from "@notation/aws/resources/kafka";

export const access = new KafkaClusterPolicy("events:access", {
  config: {
    ClusterArn: events.outputRef("ClusterArn"),
    Policy: {
      Version: "2012-10-17",
      Statement: [
        {
          Effect: "Allow",
          Principal: { AWS: "123456789012" },
          Action: [
            "kafka:CreateVpcConnection",
            "kafka:GetBootstrapBrokers",
            "kafka:DescribeClusterV2",
          ],
          Resource: events.outputRef("ClusterArn"),
        },
      ],
    },
  },
});
```

A cluster has one policy, and `Policy` replaces all of it. Create fails if the cluster has a policy already. If someone writes one just before deploy does, deploy might overwrite it. Destroying the resource removes the policy, and the other accounts lose their access.

If someone deletes the cluster in AWS, the next deploy creates an empty one with another ARN. Its topics, secrets and policy can't move to the new ARN, so deploy refuses them. Remove them from your code and deploy, then add them back and deploy again.

## VPC connection

```ts [infra/events.ts]
import { KafkaVpcConnection } from "@notation/aws/resources/kafka";

export const orders = new KafkaVpcConnection("orders", {
  config: {
    TargetClusterArn:
      "arn:aws:kafka:eu-west-1:123456789012:cluster/orders/abcd1234-5678-90ab-cdef-1234567890ab-1",
    Authentication: "SASL_IAM",
    VpcId: "vpc-0123456789abcdef0",
    ClientSubnets: ["subnet-0123456789abcdef0", "subnet-0fedcba9876543210"],
    SecurityGroups: ["sg-0123456789abcdef0"],
  },
});
```

`KafkaVpcConnection` is **Untested**. All of these parameters are required and fixed. Only `Tags` can change. First turn on private connectivity for the authentication type on the cluster. Choose at least two subnets in the Availability Zones of the cluster.

Deploy waits until the connection is available. Clients lose their connection when you destroy it. The output is `VpcConnectionArn`.

## Assessment

An assessment checks once whether a Standard cluster can be upgraded to Express brokers:

```ts [infra/events.ts]
import { KafkaAssessment } from "@notation/aws/resources/kafka";

export const upgrade = new KafkaAssessment("upgrade", {
  config: {
    ClusterArn:
      "arn:aws:kafka:eu-west-1:123456789012:cluster/orders/abcd1234-5678-90ab-cdef-1234567890ab-1",
    AssessmentType: "UPDATE_BROKER_TYPE",
    AssessmentParameters: { TargetInstanceType: "express.m7g.large" },
  },
});
```

`ClusterArn` and `AssessmentType` are required. Deploy waits until the report is complete, which usually takes two minutes. Read the findings in the MSK console. To check the cluster again, declare another assessment. Destroying the resource deletes the report.

## Permissions

Deploy needs these permissions of `kafka`, and `TagResource` and `UntagResource` for the tags:

| Class                | Permissions                                                           |
| :------------------- | :-------------------------------------------------------------------- |
| `KafkaCluster` | `CreateClusterV2`, `DescribeClusterV2`, `DescribeClusterOperationV2`, `DeleteCluster`, and for the changes `UpdateSecurity`, `UpdateConnectivity`, `UpdateClusterKafkaVersion`, `UpdateClusterConfiguration`, `UpdateMonitoring`, `UpdateRebalancing`, `UpdateBrokerType`, `UpdateStorage`, `UpdateBrokerStorage` and `UpdateBrokerCount` |
| `KafkaScramSecretAssociation` | `BatchAssociateScramSecret`, `ListScramSecrets`, `BatchDisassociateScramSecret` |
| `KafkaClusterPolicy` | `PutClusterPolicy`, `GetClusterPolicy`, `DeleteClusterPolicy` |
| `KafkaVpcConnection` | `CreateVpcConnection`, `DescribeVpcConnection`, `DeleteVpcConnection` |
| `KafkaAssessment`    | `CreateAssessment`, `DescribeAssessment`, `DeleteAssessment`          |

`KafkaTopic` needs permissions of `kafka-cluster` instead: `Connect`, `CreateTopic`, `DescribeTopic`, `DescribeTopicDynamicConfiguration`, `AlterTopic`, `AlterTopicDynamicConfiguration` and `DeleteTopic`.

A cluster also needs the permissions of EC2, KMS and IAM that AWS lists for creating one.
