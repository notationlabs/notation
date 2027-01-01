// Leaves out IsDefault, since the default group is a setting of the whole
// account.
export const example = (prefix: string) => {
  const config = {
    GroupName: prefix,
    Include: [{ email_domain: { domain: "example.com" } }],
  };
  return {
    config: {
      ...config,
      Exclude: [{ email: { email: "contractor@example.com" } }],
    },
    drift: { ...config, Require: [{ geo: { country_code: "GB" } }] },
    changed: {
      ...config,
      Include: [...config.Include, { ip: { ip: "192.0.2.0/24" } }],
    },
  };
};
