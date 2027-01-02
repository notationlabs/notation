// CloudFront can return the names in a list in another order.
export const example = (prefix: string) => ({
  config: {
    Name: `${prefix}-origin-request`,
    Comment: "created",
    HeadersConfig: {
      HeaderBehavior: "allViewerAndWhitelistCloudFront" as const,
      Headers: {
        Quantity: 3,
        Items: [
          "CloudFront-Viewer-Country",
          "CloudFront-Is-Mobile-Viewer",
          "CloudFront-Viewer-City",
        ],
      },
    },
    CookiesConfig: { CookieBehavior: "all" as const },
    QueryStringsConfig: {
      QueryStringBehavior: "whitelist" as const,
      QueryStrings: {
        Quantity: 4,
        Items: ["page", "sort", "filter", "locale"],
      },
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
      Cookies: { Quantity: 3, Items: ["session", "theme", "basket"] },
    },
    QueryStringsConfig: { QueryStringBehavior: "all" as const },
  },
});
