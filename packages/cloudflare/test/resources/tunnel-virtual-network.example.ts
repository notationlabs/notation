// Leaves out IsDefaultNetwork, since the default network is a setting of the
// whole account.
export const example = (prefix: string) => ({
  config: { VirtualNetworkName: prefix, Comment: "staging" },
  drift: { VirtualNetworkName: `${prefix}-drift`, Comment: "drift" },
  changed: { VirtualNetworkName: `${prefix}-changed`, Comment: "" },
});
