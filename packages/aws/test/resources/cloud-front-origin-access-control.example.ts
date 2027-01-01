export const example = (prefix: string) => ({
  config: {
    Name: `${prefix}-access`,
    Description: "created",
    SigningProtocol: "sigv4" as const,
    SigningBehavior: "always" as const,
    OriginAccessControlOriginType: "s3" as const,
  },
  drift: {
    Name: `${prefix}-access`,
    Description: "drifted",
    SigningProtocol: "sigv4" as const,
    SigningBehavior: "never" as const,
    OriginAccessControlOriginType: "s3" as const,
  },
  // Renames the origin access control and leaves out the description.
  changed: {
    Name: `${prefix}-access-renamed`,
    SigningProtocol: "sigv4a" as const,
    SigningBehavior: "no-override" as const,
    OriginAccessControlOriginType: "lambda" as const,
  },
});
