import { EC2ElasticIp } from "src/resources/ec2";
import { defaultVpc } from "../default-vpc";

const { subnetIds } = await defaultVpc();

/** No route leads to the gateway, so it carries no traffic. */
export function example(prefix: string) {
  const address = new EC2ElasticIp("address", {
    config: { Tags: { Name: prefix } },
  });
  const fixed = {
    SubnetId: subnetIds[0]!,
    AllocationId: address.outputRef("AllocationId"),
  };
  return {
    dependencies: { address },
    config: { ...fixed, Tags: { Name: prefix, stage: "one" } },
    changed: { ...fixed, Tags: { Name: prefix, stage: "two" } },
    drift: { ...fixed, Tags: { Name: prefix, added: "outside" } },
    timeout: 900,
  };
}
