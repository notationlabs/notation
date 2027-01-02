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
      ResourcesVpcConfig: network(["192.0.2.0/24"]),
      ZonalShiftConfig: { enabled: false },
      Tags: { Name: prefix, stage: "one" },
    },
    changed: {
      ...settings,
      ResourcesVpcConfig: network(["198.51.100.0/24"]),
      ZonalShiftConfig: { enabled: true },
      Tags: { Name: prefix, stage: "two" },
    },
    drift: {
      ...settings,
      ResourcesVpcConfig: network(["203.0.113.0/24"]),
      ZonalShiftConfig: { enabled: false },
      Tags: { Name: prefix, added: "outside" },
    },
    // Another create takes about ten minutes.
    recreate: false,
    timeout: 1800,
  };
}
