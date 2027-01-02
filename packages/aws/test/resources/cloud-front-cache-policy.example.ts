const none = {
  EnableAcceptEncodingGzip: false,
  EnableAcceptEncodingBrotli: false,
  HeadersConfig: { HeaderBehavior: "none" as const },
  CookiesConfig: { CookieBehavior: "none" as const },
  QueryStringsConfig: { QueryStringBehavior: "none" as const },
};

// CloudFront can return the names in a list in another order.
export const example = (prefix: string) => ({
  config: {
    Name: `${prefix}-cache`,
    Comment: "created",
    MinTTL: 1,
    DefaultTTL: 60,
    MaxTTL: 3_600,
    ParametersInCacheKeyAndForwardedToOrigin: {
      // Leaves out EnableAcceptEncodingBrotli, which CloudFront fills in.
      EnableAcceptEncodingGzip: true,
      HeadersConfig: {
        HeaderBehavior: "whitelist" as const,
        Headers: {
          Quantity: 4,
          Items: ["x-language", "x-tenant", "Accept", "x-currency"],
        },
      },
      CookiesConfig: {
        CookieBehavior: "allExcept" as const,
        Cookies: {
          Quantity: 4,
          Items: ["session", "theme", "basket", "locale"],
        },
      },
      QueryStringsConfig: { QueryStringBehavior: "all" as const },
    },
  },
  drift: {
    Name: `${prefix}-cache`,
    Comment: "drifted",
    MinTTL: 0,
    DefaultTTL: 30,
    MaxTTL: 90,
    ParametersInCacheKeyAndForwardedToOrigin: none,
  },
  // Renames the policy and leaves out the comment.
  changed: {
    Name: `${prefix}-cache-renamed`,
    MinTTL: 0,
    DefaultTTL: 120,
    MaxTTL: 7_200,
    ParametersInCacheKeyAndForwardedToOrigin: {
      ...none,
      EnableAcceptEncodingGzip: true,
      EnableAcceptEncodingBrotli: true,
      QueryStringsConfig: {
        QueryStringBehavior: "whitelist" as const,
        QueryStrings: { Quantity: 3, Items: ["page", "sort", "filter"] },
      },
    },
  },
});
