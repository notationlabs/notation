export const example = (prefix: string) => {
  const config = {
    NamespaceName: prefix,
    // Stays off, so that the test never serves a public endpoint.
    PublicEndpointParams: {
      enabled: false,
      rate_limit: { period_ms: 3600000, requests: 1 },
      // Cloudflare returns these three even when a request leaves them out.
      // Without them, each deploy would find a change.
      default_domain_enabled: true,
      instances_allowed: [],
      custom_domains: [],
    },
  };
  return {
    config: { ...config, Description: "Shop help pages" },
    drift: { ...config, Description: "Changed outside deploy" },
    // Leaves out Description and PublicEndpointParams, so that the update
    // clears them.
    changed: { NamespaceName: prefix },
    // After a delete, Cloudflare can still return the namespace for a while.
    // Deploy then refuses to create it, as it does for any existing namespace.
    recreate: false,
  };
};
