export function example(prefix: string) {
  const config = {
    CacheParameterGroupName: prefix,
    CacheParameterGroupFamily: "valkey8",
    Description: "Parameters of the shop",
    Parameters: { "maxmemory-policy": "allkeys-lru", timeout: "60" },
    Tags: { purpose: "test", team: "shop" },
  };
  const changed = {
    ...config,
    // Deploy resets `timeout` to its default.
    Parameters: { "maxmemory-policy": "noeviction" },
    Tags: { team: "web" },
  };
  return {
    config,
    changed,
    drift: { ...changed, Parameters: { timeout: "30" } },
  };
}
