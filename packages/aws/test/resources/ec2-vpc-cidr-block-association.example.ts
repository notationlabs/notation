import { EC2Vpc } from "src/resources/ec2";

export function example(prefix: string) {
  const vpc = new EC2Vpc("vpc", {
    config: { CidrBlock: "10.91.0.0/16", Tags: { Name: prefix } },
  });
  const VpcId = vpc.outputRef("VpcId");
  return {
    dependencies: { vpc },
    config: { VpcId, CidrBlock: "10.92.0.0/16" },
    changed: { VpcId, CidrBlock: "10.93.0.0/16" },
    refusesReplace: "would take its addresses from the VPC",
  };
}

/** Asks Amazon for a range, which only the output has. */
export function amazonExample(prefix: string) {
  const spec = example(prefix);
  const { VpcId } = spec.config;
  return {
    ...spec,
    config: { VpcId, AmazonProvidedIpv6CidrBlock: true as const },
  };
}
