export function example(prefix: string) {
  const config = {
    ClusterName: prefix,
    CapacityProviders: ["FARGATE"],
    // AWS returns base 0 for an entry that sets none, so always set it.
    DefaultCapacityProviderStrategy: [
      { capacityProvider: "FARGATE", weight: 1, base: 0 },
    ],
    Settings: [{ name: "containerInsights" as const, value: "enabled" }],
    Tags: { team: "shop" },
  };
  return {
    config,
    // Leaves out the capacity providers and the strategy, which removes them.
    changed: { ClusterName: prefix, Tags: { team: "web" } },
  };
}
