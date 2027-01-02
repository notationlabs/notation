// Denies everything, so the user can do nothing at any time.
const boundary = (name: string) => `arn:aws:iam::aws:policy/${name}`;

export const example = (prefix: string) => {
  const config = {
    UserName: `${prefix}-user`,
    Path: "/",
    PermissionsBoundary: null as string | null,
    Tags: { Name: prefix, stage: "one" } as Record<string, string>,
  };
  return {
    config,
    changed: {
      ...config,
      Path: "/ne2e/",
      PermissionsBoundary: boundary("AWSDenyAll"),
      Tags: { Name: prefix },
    },
    drift: {
      ...config,
      PermissionsBoundary: null,
      Tags: { Name: prefix, added: "outside" },
    },
  };
};
