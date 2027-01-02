# Amazon MSK

Amazon Managed Streaming for Apache Kafka (MSK) runs Kafka clusters. Notation manages private connections to a cluster, and reports on whether a cluster can be upgraded. Create the cluster and its topics with another tool.

> **These resources are Untested.** They only follow AWS's documentation, and no test of Notation runs them against AWS. Try them on a test account first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) one of them, even with `--override-loss-protection`. You can still destroy them.

| Class                                   | Manages                                                   | Status       |
| :-------------------------------------- | :-------------------------------------------------------- | :----------- |
| [`KafkaVpcConnection`](#vpc-connection) | A private connection from a VPC to a cluster              | **Untested** |
| [`KafkaAssessment`](#assessment)        | A report on whether a cluster can move to Express brokers | **Untested** |

MSK is an [optional service](./overview.md#optional-services), so install its package first:

```sh [Terminal]
@pm.add("@notation/blueprints-aws-kafka")
```

Import the classes from the path of the service, `@notation/aws/resources/kafka`.

A **fixed** parameter can't change after the resource is created. Deploy refuses the change, and can't see one that was made outside your code. Only `Tags` can change in both classes.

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

All of these parameters are required and fixed. First turn on private connectivity for the authentication type on the cluster. Choose at least two subnets in the Availability Zones of the cluster.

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
| `KafkaVpcConnection` | `CreateVpcConnection`, `DescribeVpcConnection`, `DeleteVpcConnection` |
| `KafkaAssessment`    | `CreateAssessment`, `DescribeAssessment`, `DeleteAssessment`          |
