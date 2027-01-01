export const example = (prefix: string) => {
  const config = {
    PolicyName: prefix,
    AlertType: "incident_alert" as const,
    // A disabled policy sends nothing.
    Enabled: false,
    Mechanisms: { email: [{ id: `${prefix}@example.com` }] },
  };
  return {
    config: {
      ...config,
      Description: "Cloudflare incidents",
      Filters: { incident_impact: ["INCIDENT_IMPACT_MAJOR" as const] },
    },
    drift: {
      ...config,
      Description: "Changed outside deploy",
      Filters: { incident_impact: ["INCIDENT_IMPACT_MINOR" as const] },
    },
    // Leaves out Description and Filters, so that the update sends empty ones.
    changed: { ...config, PolicyName: `${prefix}-changed` },
  };
};
