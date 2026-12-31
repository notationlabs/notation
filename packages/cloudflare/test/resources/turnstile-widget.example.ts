export const example = (prefix: string) => {
  const config = {
    WidgetName: `${prefix}-signup`,
    Domains: ["example.com"],
    Mode: "managed" as const,
  };
  return {
    config: { ...config, ClearanceLevel: "interactive" as const },
    drift: { ...config, WidgetName: `${prefix}-drift` },
    // Leaves out ClearanceLevel, so that the update clears it.
    changed: {
      ...config,
      Domains: ["example.com", "example.org"],
      Mode: "non-interactive" as const,
    },
  };
};
