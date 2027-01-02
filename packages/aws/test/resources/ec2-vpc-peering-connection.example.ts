import { EC2Vpc } from "src/resources/ec2";

// Nobody accepts the request, so it stays pending.
export function example(prefix: string) {
  const vpc = (id: string, CidrBlock: string) =>
    new EC2Vpc(id, { config: { CidrBlock, Tags: { Name: prefix } } });
  const requester = vpc("requester", "10.91.0.0/16");
  const accepter = vpc("accepter", "10.92.0.0/16");
  const fixed = {
    VpcId: requester.outputRef("VpcId"),
    PeerVpcId: accepter.outputRef("VpcId"),
  };
  return {
    dependencies: { requester, accepter },
    config: { ...fixed, Tags: { Name: prefix, stage: "one" } },
    changed: { ...fixed, Tags: { Name: prefix, stage: "two" } },
    drift: { ...fixed, Tags: { Name: prefix, added: "outside" } },
  };
}
