export const example = (prefix: string) => ({
  config: {
    ListName: prefix,
    Type: "DOMAIN" as const,
    Description: "Blocked sites",
    Items: [
      { value: "games.example.com", description: "Games" },
      { value: "ads.example.com" },
    ],
  },
  drift: {
    ListName: `${prefix}-drift`,
    Type: "DOMAIN" as const,
    Description: "Drift",
    Items: [{ value: "drift.example.com" }],
  },
  changed: {
    ListName: `${prefix}-changed`,
    Type: "DOMAIN" as const,
    Description: "Blocked hostnames",
    Items: [
      { value: "video.example.com" },
      { value: "ads.example.com", description: "Ads" },
    ],
  },
});
