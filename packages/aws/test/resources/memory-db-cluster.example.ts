import { MemoryDBACL, MemoryDBSubnetGroup } from "src/resources/memorydb";
import { defaultVpc } from "../default-vpc";
import { closedGroup } from "../network";

const { subnetIds } = await defaultVpc();

export function example(prefix: string) {
  const subnets = new MemoryDBSubnetGroup("subnets", {
    config: {
      SubnetGroupName: prefix,
      Description: "A Notation test",
      SubnetIds: subnetIds.slice(0, 2),
    },
  });
  const acl = new MemoryDBACL("acl", { config: { ACLName: prefix } });
  const one = closedGroup("one", prefix);
  const two = closedGroup("two", prefix);
  const fixed = {
    ClusterName: prefix,
    Engine: "valkey",
    NodeType: "db.t4g.small",
    NumShards: 1,
    SubnetGroupName: subnets.outputRef("SubnetGroupName"),
    TLSEnabled: true,
  };
  return {
    dependencies: { subnets, acl, one, two },
    config: {
      ...fixed,
      ACLName: "open-access",
      Description: "one",
      NumReplicasPerShard: 0,
      SecurityGroupIds: [one.outputRef("GroupId")],
      MaintenanceWindow: "sun:03:00-sun:04:00",
      SnapshotRetentionLimit: 0,
      Tags: { Name: prefix, stage: "one" },
    },
    changed: {
      ...fixed,
      ACLName: acl.outputRef("ACLName"),
      Description: "two",
      NumReplicasPerShard: 1,
      SecurityGroupIds: [two.outputRef("GroupId")],
      MaintenanceWindow: "mon:03:00-mon:04:00",
      SnapshotRetentionLimit: 1,
      Tags: { Name: prefix, stage: "two" },
    },
    drift: {
      ...fixed,
      ACLName: acl.outputRef("ACLName"),
      Description: "outside",
      NumReplicasPerShard: 1,
      SecurityGroupIds: [one.outputRef("GroupId"), two.outputRef("GroupId")],
      MaintenanceWindow: "tue:03:00-tue:04:00",
      SnapshotRetentionLimit: 2,
      Tags: { Name: prefix, added: "outside" },
    },
    // Another create takes about a quarter of an hour.
    recreate: false,
    writeOnly: ["SecurityGroupIds" as const, "NumReplicasPerShard" as const],
    timeout: 1800,
  };
}
