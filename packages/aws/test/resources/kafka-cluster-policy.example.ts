import { getAwsAccountId } from "src/resources/context";
import { kafkaCluster } from "../kafka";

const account = await getAwsAccountId();

export function example(prefix: string) {
  const cluster = kafkaCluster(prefix);
  const ClusterArn = cluster.outputRef("ClusterArn");
  const policy = (...Action: string[]) => ({
    Version: "2012-10-17" as const,
    Statement: [
      {
        Effect: "Allow" as const,
        Principal: { AWS: `arn:aws:iam::${account}:root` },
        Action,
        Resource: ClusterArn,
      },
    ],
  });
  return {
    dependencies: { cluster },
    config: { ClusterArn, Policy: policy("kafka:DescribeClusterV2") },
    changed: {
      ClusterArn,
      Policy: policy("kafka:DescribeClusterV2", "kafka:GetBootstrapBrokers"),
    },
    drift: { ClusterArn, Policy: policy("kafka:GetBootstrapBrokers") },
    timeout: 5400,
  };
}
