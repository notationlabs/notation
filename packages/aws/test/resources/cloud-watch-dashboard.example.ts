const text = (markdown: string, rest: object = {}) => ({
  type: "text",
  width: 6,
  height: 3,
  properties: { markdown },
  ...rest,
});

// An account has three dashboards for free, and this test uses one.
export const example = (prefix: string) => ({
  config: {
    DashboardName: prefix,
    DashboardBody: { start: "-PT3H", widgets: [text("one"), text("two")] },
    Tags: { run: prefix, stage: "one" },
  },
  // Leaves out a member of the body and a tag, so that the update removes them.
  changed: {
    DashboardName: prefix,
    DashboardBody: { widgets: [text("two", { x: 6, y: 0 })] },
    Tags: { run: prefix },
  },
  drift: {
    DashboardName: prefix,
    DashboardBody: { widgets: [text("outside")] },
    Tags: { run: prefix, added: "outside" },
  },
});
