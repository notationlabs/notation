import { EC2DhcpOptions, EC2Vpc } from "src/resources/ec2";

export function example(prefix: string) {
  const Tags = { Name: prefix };
  const vpc = new EC2Vpc("vpc", {
    config: { CidrBlock: "10.91.0.0/16", Tags },
  });
  const options = (id: string) =>
    new EC2DhcpOptions(id, {
      config: {
        DhcpConfigurations: [
          { Key: "domain-name", Values: [`${id}.${prefix}.internal`] },
          { Key: "domain-name-servers", Values: ["AmazonProvidedDNS"] },
        ],
        Tags,
      },
    });
  const first = options("first");
  const second = options("second");
  const use = (set: typeof first) => ({
    VpcId: vpc.outputRef("VpcId"),
    DhcpOptionsId: set.outputRef("DhcpOptionsId"),
  });
  return {
    dependencies: { vpc, first, second },
    config: use(first),
    changed: use(second),
    drift: use(first),
  };
}
