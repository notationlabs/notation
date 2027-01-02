export const example = (prefix: string) => ({
  config: { Name: prefix },
  changed: { Name: `${prefix}-renamed` },
  refusesReplace: "can't rename a CIDR collection",
});
