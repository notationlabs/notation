import { eksCluster } from "../eks";

// Kube-proxy works without nodes, so the add-on becomes active.
const AddonName = "kube-proxy";
// EKS keeps the old builds of a version.
const older = "v1.36.0-eksbuild.75";
const newest = "v1.36.0-eksbuild.77";

export function example(prefix: string) {
  const cluster = eksCluster(prefix);
  const fixed = { ClusterName: cluster.outputRef("Name"), AddonName };
  const values = (cpu: string) =>
    JSON.stringify({ resources: { requests: { cpu } } });
  return {
    dependencies: { cluster },
    config: {
      ...fixed,
      AddonVersion: older,
      ConfigurationValues: values("50m"),
      Tags: { Name: prefix, stage: "one" },
    },
    changed: {
      ...fixed,
      AddonVersion: newest,
      ConfigurationValues: values("60m"),
      Tags: { Name: prefix, stage: "two" },
    },
    drift: {
      ...fixed,
      AddonVersion: newest,
      ConfigurationValues: values("70m"),
      Tags: { Name: prefix, added: "outside" },
    },
    timeout: 1800,
  };
}
