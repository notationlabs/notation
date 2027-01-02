const list = <T>(...Items: T[]) => ({ Quantity: Items.length, Items });

export const example = (prefix: string) => ({
  // Leaves out the members that CloudFront fills in.
  config: {
    Name: `${prefix}-headers`,
    Comment: "created",
    CorsConfig: {
      AccessControlAllowOrigins: list(
        "https://b.example.com",
        "https://a.example.com",
      ),
      AccessControlAllowHeaders: list("x-b", "X-A"),
      AccessControlAllowMethods: list<"POST" | "GET">("POST", "GET"),
      AccessControlAllowCredentials: false,
      OriginOverride: true,
    },
    SecurityHeadersConfig: {
      StrictTransportSecurity: { Override: true, AccessControlMaxAgeSec: 60 },
      FrameOptions: { Override: true, FrameOption: "DENY" as const },
    },
    ServerTimingHeadersConfig: { Enabled: true, SamplingRate: 50 },
    CustomHeadersConfig: list(
      { Header: "x-b", Value: "1", Override: true },
      { Header: "X-A", Value: "", Override: false },
    ),
    RemoveHeadersConfig: { Quantity: 0 },
  },
  drift: {
    Name: `${prefix}-headers`,
    Comment: "drifted",
    CorsConfig: {
      AccessControlAllowOrigins: list("*"),
      AccessControlAllowHeaders: list("*"),
      AccessControlAllowMethods: list("ALL" as const),
      AccessControlExposeHeaders: list("x-outside"),
      AccessControlMaxAgeSec: 600,
      AccessControlAllowCredentials: false,
      OriginOverride: false,
    },
    SecurityHeadersConfig: {
      ContentTypeOptions: { Override: false },
    },
    CustomHeadersConfig: list({ Header: "x-c", Value: "3", Override: true }),
    RemoveHeadersConfig: list({ Header: "Age" }),
  },
  // Renames the policy, and leaves out the comment and the Server-Timing header.
  changed: {
    Name: `${prefix}-headers-renamed`,
    CorsConfig: {
      AccessControlAllowOrigins: list("https://*.example.com"),
      AccessControlAllowHeaders: list("x-b"),
      AccessControlAllowMethods: list("GET" as const),
      AccessControlAllowCredentials: true,
      OriginOverride: false,
    },
    SecurityHeadersConfig: {
      XSSProtection: { Override: true, Protection: true },
      ReferrerPolicy: {
        Override: true,
        ReferrerPolicy: "same-origin" as const,
      },
    },
    CustomHeadersConfig: list({ Header: "x-b", Value: "2", Override: true }),
    RemoveHeadersConfig: list({ Header: "Server" }, { Header: "x-powered-by" }),
  },
});
