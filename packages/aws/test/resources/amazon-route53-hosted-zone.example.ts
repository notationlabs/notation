import { EC2Vpc } from "src/resources/ec2";

const settings = (Name: string) => ({
  config: { Name, Comment: "created", Tags: { Name, stage: "one" } },
  drift: { Name, Comment: "drifted", Tags: { Name, added: "outside" } },
  // Leaves out the comment, which clears it.
  changed: { Name, Tags: { Name, stage: "two" } },
});

// AWS reserves example.com, so Route 53 refuses a zone under it.
export const example = (prefix: string) => settings(`${prefix}.test`);

/** A private zone, which a VPC of its own uses. */
export function privateExample(prefix: string) {
  const vpc = new EC2Vpc("vpc", {
    config: { CidrBlock: "10.92.0.0/16", Tags: { Name: prefix } },
  });
  const VPC = {
    VPCId: vpc.outputRef("VpcId"),
    VPCRegion: process.env.AWS_REGION as "eu-west-2",
  };
  const { config, drift, changed } = settings(`${prefix}-private.test`);
  return {
    dependencies: { vpc },
    config: { ...config, VPC },
    drift: { ...drift, VPC },
    changed: { ...changed, VPC },
  };
}
