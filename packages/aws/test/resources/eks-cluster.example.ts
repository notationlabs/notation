import { clusterParts } from "../eks";

export function example(prefix: string) {
  const { role, settings } = clusterParts(prefix);
  const network = (publicAccessCidrs: string[]) => ({
    ...settings.ResourcesVpcConfig,
    endpointPublicAccess: true,
    endpointPrivateAccess: true,
    publicAccessCidrs,
  });
  return {
    dependencies: { role },
    config: {
      ...settings,
      ResourcesVpcConfig: network(["1.1.1.1/32"]),
      ZonalShiftConfig: { enabled: false },
      Tags: { Name: prefix, stage: "one" },
    },
    changed: {
      ...settings,
      ResourcesVpcConfig: network(["8.8.8.8/32"]),
      ZonalShiftConfig: { enabled: true },
      Tags: { Name: prefix, stage: "two" },
    },
    drift: {
      ...settings,
      ResourcesVpcConfig: network(["9.9.9.9/32"]),
      ZonalShiftConfig: { enabled: false },
      Tags: { Name: prefix, added: "outside" },
    },
    // Another create takes about ten minutes.
    recreate: false,
    timeout: 1800,
  };
}
