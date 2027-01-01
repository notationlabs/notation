// Each list has one name, because CloudFront can return several in another
// order.
export const example = (prefix: string) => ({
  config: {
    Name: `${prefix}-origin-request`,
    Comment: "created",
    HeadersConfig: {
      HeaderBehavior: "allViewerAndWhitelistCloudFront" as const,
      Headers: { Quantity: 1, Items: ["CloudFront-Viewer-Country"] },
    },
    CookiesConfig: { CookieBehavior: "all" as const },
    QueryStringsConfig: {
      QueryStringBehavior: "whitelist" as const,
      QueryStrings: { Quantity: 1, Items: ["page"] },
    },
  },
  drift: {
    Name: `${prefix}-origin-request`,
    Comment: "drifted",
    HeadersConfig: { HeaderBehavior: "none" as const },
    CookiesConfig: { CookieBehavior: "none" as const },
    QueryStringsConfig: { QueryStringBehavior: "none" as const },
  },
  // Renames the policy and leaves out the comment.
  changed: {
    Name: `${prefix}-origin-request-renamed`,
    HeadersConfig: { HeaderBehavior: "allViewer" as const },
    CookiesConfig: {
      CookieBehavior: "allExcept" as const,
      Cookies: { Quantity: 1, Items: ["session"] },
    },
    QueryStringsConfig: { QueryStringBehavior: "all" as const },
  },
});
