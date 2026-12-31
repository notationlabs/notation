/** The settings that the tests of the other AI Gateway resources use. */
export const gatewayConfig = (prefix: string) => ({
  GatewayId: prefix,
  CacheInvalidateOnUpdate: false,
  CacheTtl: 0,
  CollectLogs: false,
  RateLimitingInterval: 0,
  RateLimitingLimit: 0,
});

export const example = (prefix: string) => {
  const config = gatewayConfig(prefix);
  return {
    config: { ...config, RetryMaxAttempts: 2, RetryDelay: 500 },
    drift: { ...config, CacheTtl: 60 },
    // Leaves out the retry settings, which the update then keeps.
    changed: {
      ...config,
      CacheTtl: 300,
      RateLimitingInterval: 60,
      RateLimitingLimit: 100,
      RateLimitingTechnique: "sliding" as const,
    },
  };
};
