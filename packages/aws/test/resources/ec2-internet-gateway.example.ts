import { EC2Vpc } from "src/resources/ec2";

export function example(prefix: string) {
  const vpc = new EC2Vpc("vpc", {
    config: { CidrBlock: "10.91.0.0/16", Tags: { Name: prefix } },
  });
  return {
    dependencies: { vpc },
    config: { Tags: { Name: prefix } },
    changed: {
      VpcId: vpc.outputRef("VpcId"),
      Tags: { Name: prefix, stage: "two" },
    },
    drift: { Tags: { Name: prefix } },
  };
}
