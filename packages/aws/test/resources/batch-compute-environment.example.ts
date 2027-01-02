import { defaultSecurityGroup, defaultVpc } from "../default-vpc";

const { VpcId, subnetIds } = await defaultVpc();
const securityGroupIds = [await defaultSecurityGroup(VpcId)];

/** With Fargate, an environment without jobs is free. */
export function example(prefix: string) {
  const fixed = {
    ComputeEnvironmentName: `${prefix}-fargate`,
    Type: "MANAGED" as const,
  };
  const resources = (maxvCpus: number) => ({
    type: "FARGATE" as const,
    maxvCpus,
    subnets: [subnetIds[1]!, subnetIds[0]!],
    securityGroupIds,
  });
  return {
    config: {
      ...fixed,
      ComputeResources: resources(1),
      Tags: { run: prefix, stage: "one" },
    },
    changed: {
      ...fixed,
      State: "DISABLED" as const,
      ComputeResources: resources(2),
      EcsSettings: { containerInsights: "DISABLED" as const },
      Tags: { run: prefix },
    },
    drift: {
      ...fixed,
      State: "ENABLED" as const,
      ComputeResources: resources(3),
      Tags: { run: prefix, added: "outside" },
    },
    // Batch only creates an environment that is enabled.
    recreate: false,
  };
}
