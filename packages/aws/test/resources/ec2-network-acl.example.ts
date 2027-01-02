import { EC2Vpc } from "src/resources/ec2";
import { useVpcSlot } from "../ec2";

useVpcSlot();

export function example(prefix: string) {
  const vpc = new EC2Vpc("vpc", {
    config: { CidrBlock: "10.91.0.0/16", Tags: { Name: prefix } },
  });
  const VpcId = vpc.outputRef("VpcId");
  return {
    dependencies: { vpc },
    config: { VpcId, Tags: { Name: prefix, stage: "one" } },
    changed: { VpcId, Tags: { Name: prefix, stage: "two" } },
    drift: { VpcId, Tags: { Name: prefix, added: "outside" } },
  };
}
