import { EKSCluster } from "src/resources/eks";
import { defaultVpc } from "./default-vpc";
import { serviceRole } from "./service-role";

const { subnetIds } = await defaultVpc();

export const KUBERNETES_VERSION = "1.36";

/** The settings of a cluster in the default VPC, and the role it needs. */
export function clusterParts(prefix: string) {
  const role = serviceRole(`${prefix}-cluster`, "eks.amazonaws.com", [
    "AmazonEKSClusterPolicy",
  ]);
  return {
    role,
    settings: {
      Name: prefix,
      Version: KUBERNETES_VERSION,
      RoleArn: role.outputRef("Arn"),
      ResourcesVpcConfig: { subnetIds: subnetIds.slice(0, 2) },
      AccessConfig: { authenticationMode: "API" as const },
      // With the standard support, AWS never charges more for an old version.
      UpgradePolicy: { supportType: "STANDARD" as const },
      DeletionProtection: false,
    },
  };
}

export const eksCluster = (prefix: string) =>
  new EKSCluster("cluster", {
    config: { ...clusterParts(prefix).settings, Tags: { Name: prefix } },
  });
