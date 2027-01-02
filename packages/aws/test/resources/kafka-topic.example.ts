import { kafkaCluster } from "../kafka";

export function example(prefix: string) {
  const cluster = kafkaCluster(prefix);
  const topic = {
    ClusterArn: cluster.outputRef("ClusterArn"),
    TopicName: "orders",
    ReplicationFactor: 2,
  };
  // Only Kafka's own tools can lower the count, so there is no drift to repair.
  return {
    dependencies: { cluster },
    config: { ...topic, PartitionCount: 1 },
    changed: { ...topic, PartitionCount: 2 },
    timeout: 5400,
  };
}
