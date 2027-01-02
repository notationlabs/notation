/** @module-tag cost */
import { EC2SecurityGroup, EC2VpcEndpoint } from "src/resources/ec2";
import { testLifecycle } from "../../../core/test/resource-lifecycle";
import { defaultVpc } from "../default-vpc";
import { describeE2e, region, runPrefix } from "../e2e";

const { VpcId, subnetIds } = await defaultVpc();

// Private DNS stays off, because it would send the calls of everything else in
// the default VPC through this endpoint.
describeE2e("EC2VpcEndpoint of the type Interface", () => {
  testLifecycle(EC2VpcEndpoint, runPrefix, (prefix) => {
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
      VpcId,
      VpcEndpointType: "Interface" as const,
      ServiceName: `com.amazonaws.${region}.sqs`,
      PrivateDnsEnabled: false,
    };
    return {
      dependencies: { one, two },
      config: {
        ...fixed,
        SubnetIds: subnetIds.slice(0, 1),
        SecurityGroupIds: [one.outputRef("GroupId")],
        Tags: { Name: prefix, stage: "one" },
      },
      changed: {
        ...fixed,
        SubnetIds: subnetIds.slice(0, 2),
        SecurityGroupIds: [two.outputRef("GroupId")],
        Tags: { Name: prefix, stage: "two" },
      },
      drift: {
        ...fixed,
        SubnetIds: subnetIds.slice(1, 2),
        SecurityGroupIds: [one.outputRef("GroupId")],
        Tags: { Name: prefix, added: "outside" },
      },
      timeout: 900,
    };
  });
});
