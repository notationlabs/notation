// Leaves out Name, which deploy generates from the prefix.
export const example = (_prefix: string) => {
  const config = {
    Policies: [
      {
        effect: "allow" as const,
        permissionGroups: ["Account Settings Read"],
        resources: {
          [`com.cloudflare.api.account.${process.env.CLOUDFLARE_ACCOUNT_ID}`]:
            "*",
        },
      },
    ],
    Condition: { requestIp: { in: ["192.0.2.0/24", "198.51.100.0/24"] } },
    ExpiresOn: "2030-01-01T00:00:00Z",
  };
  const changed = {
    ...config,
    Condition: { requestIp: { notIn: ["203.0.113.0/24"] } },
    ExpiresOn: "2031-06-01T12:30:00Z",
  };
  return {
    config,
    drift: {
      ...changed,
      Condition: { requestIp: { in: ["192.0.2.0/24"] } },
    },
    changed,
  };
};
