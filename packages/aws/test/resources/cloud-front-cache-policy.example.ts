const none = {
  EnableAcceptEncodingGzip: false,
  EnableAcceptEncodingBrotli: false,
  HeadersConfig: { HeaderBehavior: "none" as const },
  CookiesConfig: { CookieBehavior: "none" as const },
  QueryStringsConfig: { QueryStringBehavior: "none" as const },
};

// Each list has one name, because CloudFront can return several in another
// order.
export const example = (prefix: string) => ({
  config: {
    Name: `${prefix}-cache`,
    Comment: "created",
    MinTTL: 1,
    DefaultTTL: 60,
    MaxTTL: 3_600,
    ParametersInCacheKeyAndForwardedToOrigin: {
      EnableAcceptEncodingGzip: true,
      EnableAcceptEncodingBrotli: true,
      HeadersConfig: {
        HeaderBehavior: "whitelist" as const,
        Headers: { Quantity: 1, Items: ["x-language"] },
      },
      CookiesConfig: {
        CookieBehavior: "allExcept" as const,
        Cookies: { Quantity: 1, Items: ["session"] },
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
      QueryStringsConfig: {
        QueryStringBehavior: "whitelist" as const,
        QueryStrings: { Quantity: 1, Items: ["page"] },
      },
    },
  },
});
