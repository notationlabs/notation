export const example = (prefix: string) => ({
  config: {
    CidrBlock: "10.91.0.0/16",
    EnableDnsHostnames: true,
    Tags: { Name: prefix, stage: "one" },
  },
  // EC2 refuses hostnames without DNS support, so the order of the two counts.
  changed: {
    CidrBlock: "10.91.0.0/16",
    EnableDnsSupport: false,
    Tags: { Name: prefix, stage: "two" },
  },
  drift: {
    CidrBlock: "10.91.0.0/16",
    EnableDnsHostnames: true,
    Tags: { Name: prefix, added: "outside" },
  },
});
