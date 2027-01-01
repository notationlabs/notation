export const example = (prefix: string) => {
  const config = {
    // A list name can't have hyphens.
    ListName: prefix.replaceAll("-", "_"),
    // A Free account can have 5 redirect lists, but only 1 list of IP addresses.
    Kind: "redirect" as const,
  };
  return {
    config: { ...config, Description: "Old blog posts" },
    drift: { ...config, Description: "Changed outside deploy" },
    changed: { ...config, Description: "Old blog posts and pages" },
  };
};
