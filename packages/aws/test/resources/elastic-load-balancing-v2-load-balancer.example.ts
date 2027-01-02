import { EC2SecurityGroup } from "src/resources/ec2";
import { defaultVpc } from "../default-vpc";

const { VpcId, subnetIds } = await defaultVpc();

/** An internal load balancer needs no public addresses, which AWS bills for. */
export function example(prefix: string) {
  const group = (id: string) =>
    new EC2SecurityGroup(id, {
      config: {
        VpcId,
        Description: "A Notation test",
        Tags: { Name: prefix },
      },
    });
  const one = group("one");
  const two = group("two");
  const fixed = {
    LoadBalancerName: prefix,
    Type: "application" as const,
    Scheme: "internal" as const,
  };
  return {
    dependencies: { one, two },
    config: {
      ...fixed,
      Subnets: subnetIds.slice(0, 2),
      SecurityGroups: [one.outputRef("GroupId")],
      Attributes: { "idle_timeout.timeout_seconds": "30" },
      Tags: { Name: prefix, stage: "one" },
    },
    changed: {
      ...fixed,
      Subnets: subnetIds.slice(0, 3).reverse(),
      SecurityGroups: [two.outputRef("GroupId"), one.outputRef("GroupId")],
      Attributes: {
        "idle_timeout.timeout_seconds": "90",
        "routing.http.drop_invalid_header_fields.enabled": "true",
      },
      Tags: { Name: prefix, stage: "two" },
    },
    drift: {
      ...fixed,
      Subnets: subnetIds.slice(0, 2),
      SecurityGroups: [one.outputRef("GroupId")],
      Attributes: {
        "idle_timeout.timeout_seconds": "120",
        "routing.http.drop_invalid_header_fields.enabled": "false",
      },
      Tags: { Name: prefix, added: "outside" },
    },
    timeout: 600,
  };
}
