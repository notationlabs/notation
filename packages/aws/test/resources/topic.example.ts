export const example = (prefix: string) => ({
  config: {
    DisplayName: "Orders",
    MaximumMessageSize: 1_024,
    SignatureVersion: "2" as const,
    Tags: { run: prefix, stage: "one" },
  },
  drift: {
    DisplayName: "Changed outside",
    Tags: { run: prefix, added: "outside" },
  },
  // Leaves out MaximumMessageSize, SignatureVersion and a tag, so that the
  // update puts their defaults back.
  changed: { DisplayName: "Shipped orders", Tags: { run: prefix } },
});
