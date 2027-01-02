import { DAXSubnetGroup } from "src/resources/dax";
import { defaultVpc } from "../default-vpc";
import { closedGroup } from "../network";
import { serviceRole } from "../service-role";

const { subnetIds } = await defaultVpc();

/** The role allows nothing, because the cluster serves no table. */
export function example(prefix: string) {
  const role = serviceRole(prefix, "dax.amazonaws.com");
  const subnets = new DAXSubnetGroup("subnets", {
    config: {
      SubnetGroupName: prefix,
      Description: "A Notation test",
      SubnetIds: subnetIds.slice(0, 2),
    },
  });
  const one = closedGroup("one", prefix);
  const two = closedGroup("two", prefix);
  const fixed = {
    ClusterName: prefix,
    NodeType: "dax.t3.small",
    IamRoleArn: role.outputRef("Arn"),
    SubnetGroupName: subnets.outputRef("SubnetGroupName"),
    SSESpecification: { Enabled: true },
    ClusterEndpointEncryptionType: "TLS" as const,
  };
  return {
    dependencies: { role, subnets, one, two },
    config: {
      ...fixed,
      ReplicationFactor: 1,
      Description: "one",
      SecurityGroupIds: [one.outputRef("GroupId")],
      PreferredMaintenanceWindow: "sun:03:00-sun:04:00",
      Tags: { Name: prefix, stage: "one" },
    },
    changed: {
      ...fixed,
      ReplicationFactor: 2,
      Description: "two",
      SecurityGroupIds: [two.outputRef("GroupId")],
      PreferredMaintenanceWindow: "mon:03:00-mon:04:00",
      Tags: { Name: prefix, stage: "two" },
    },
    drift: {
      ...fixed,
      ReplicationFactor: 2,
      Description: "outside",
      SecurityGroupIds: [one.outputRef("GroupId"), two.outputRef("GroupId")],
      PreferredMaintenanceWindow: "tue:03:00-tue:04:00",
      Tags: { Name: prefix, added: "outside" },
    },
    // Another create takes about ten minutes.
    recreate: false,
    timeout: 1800,
  };
}
