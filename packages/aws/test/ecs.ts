import { afterAll, beforeAll } from "vitest";
import { ec2Client } from "src/resources/ec2/client";
import { ecsClient } from "src/resources/ecs/client";
import { runPrefix } from "./e2e";

export type EcsNetwork = { ClusterArn: string; Subnets: string[] };

/**
 * Creates an empty cluster, which is free, before the tests of a file, and
 * deletes it after them. Call the result in a test to get the cluster and the
 * subnets of the default VPC, which the tests only read.
 */
export function useCluster(): () => EcsNetwork {
  let network: EcsNetwork | undefined;
  let ClusterArn: string | undefined;
  beforeAll(async () => {
    const { Subnets } = await ec2Client().describeSubnets({
      Filters: [{ Name: "default-for-az", Values: ["true"] }],
    });
    const subnets = Subnets?.map((subnet) => subnet.SubnetId!) ?? [];
    if (!subnets.length) throw new Error("The region has no default VPC.");
    const { cluster } = await ecsClient().createCluster({
      clusterName: runPrefix,
    });
    ClusterArn = cluster!.clusterArn!;
    network = { ClusterArn, Subnets: subnets.slice(0, 2) };
  });
  afterAll(async () => {
    if (ClusterArn) await ecsClient().deleteCluster({ cluster: ClusterArn });
  });
  return () => {
    if (!network) throw new Error("The cluster does not exist yet.");
    return network;
  };
}
