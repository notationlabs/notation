import { defaultVpc } from "../default-vpc";
import { eksCluster } from "../eks";
import { serviceRole } from "../service-role";

const { subnetIds } = await defaultVpc();

export function example(prefix: string) {
  const cluster = eksCluster(prefix);
  const role = serviceRole(`${prefix}-nodes`, "ec2.amazonaws.com", [
    "AmazonEKSWorkerNodePolicy",
    "AmazonEKS_CNI_Policy",
    "AmazonEC2ContainerRegistryReadOnly",
  ]);
  const fixed = {
    ClusterName: cluster.outputRef("Name"),
    NodegroupName: prefix,
    NodeRole: role.outputRef("Arn"),
    // The nodes need the public addresses of these subnets to join the cluster.
    Subnets: subnetIds.slice(0, 2),
    InstanceTypes: ["t4g.small"],
    AmiType: "AL2023_ARM_64_STANDARD" as const,
    DiskSize: 20,
  };
  return {
    dependencies: { cluster, role },
    config: {
      ...fixed,
      ScalingConfig: { minSize: 0, maxSize: 1, desiredSize: 1 },
      Labels: { stage: "one" },
      UpdateConfig: { maxUnavailable: 1 },
      Tags: { Name: prefix, stage: "one" },
    },
    changed: {
      ...fixed,
      ScalingConfig: { minSize: 1, maxSize: 2, desiredSize: 1 },
      Labels: { stage: "two" },
      Taints: [
        { key: "team", value: "shop", effect: "PREFER_NO_SCHEDULE" as const },
      ],
      UpdateConfig: { maxUnavailable: 2 },
      Tags: { Name: prefix, stage: "two" },
    },
    drift: {
      ...fixed,
      ScalingConfig: { minSize: 1, maxSize: 3, desiredSize: 1 },
      Labels: { stage: "outside" },
      UpdateConfig: { maxUnavailable: 1 },
      Tags: { Name: prefix, added: "outside" },
    },
    timeout: 1800,
  };
}
