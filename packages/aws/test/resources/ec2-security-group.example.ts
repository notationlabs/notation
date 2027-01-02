// The group is in the default VPC, because an account can have few VPCs.
export const example = (prefix: string) => {
  const Description = "A Notation test";
  return {
    config: { Description, Tags: { Name: prefix, stage: "one" } },
    changed: { Description, Tags: { Name: prefix, stage: "two" } },
    drift: { Description, Tags: { Name: prefix, added: "outside" } },
  };
};
