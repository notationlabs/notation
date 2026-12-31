export const example = (prefix: string) => {
  const config = {
    ProviderName: `${prefix}-models`,
    Slug: prefix,
    BaseUrl: "https://models.example.com",
    Enable: false,
    Headers: JSON.stringify({ "x-team": "search" }),
  };
  return {
    config: {
      ...config,
      Beta: true,
      Description: "Self-hosted models",
      Link: "https://models.example.com/docs",
    },
    drift: { ...config, ProviderName: `${prefix}-drift` },
    // Leaves out the optional fields, so that the update clears them.
    changed: { ...config, Enable: true, Headers: "{}" },
  };
};
