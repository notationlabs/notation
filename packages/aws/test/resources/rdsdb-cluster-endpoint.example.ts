import { RDSDBCluster, RDSDBInstance } from "src/resources/rds";
import { rdsSubnetGroup } from "../databases";
import { closedGroup } from "../network";
import { randomPassword } from "../password";

export function example(prefix: string) {
  const subnets = rdsSubnetGroup(prefix);
  const group = closedGroup("group", prefix);
  const password = randomPassword("master");
  const DBSubnetGroupName = subnets.outputRef("DBSubnetGroupName");
  const cluster = new RDSDBCluster("cluster", {
    config: {
      DBClusterIdentifier: prefix,
      Engine: "aurora-postgresql",
      StorageEncrypted: true,
      DBSubnetGroupName,
      VpcSecurityGroupIds: [group.outputRef("GroupId")],
      MasterUsername: "shop",
      MasterUserPassword: password.credentials.value,
      ServerlessV2ScalingConfiguration: { MinCapacity: 0.5, MaxCapacity: 1 },
      SkipFinalSnapshot: true,
      DeletionProtection: false,
      Tags: { Name: prefix },
    },
  });
  const DBClusterIdentifier = cluster.outputRef("DBClusterIdentifier");
  const instance = new RDSDBInstance("instance", {
    config: {
      DBInstanceIdentifier: prefix,
      DBClusterIdentifier,
      Engine: "aurora-postgresql",
      DBInstanceClass: "db.serverless",
      Tags: { Name: prefix },
    },
  });
  const member = instance.outputRef("DBInstanceIdentifier");
  const fixed = {
    DBClusterEndpointIdentifier: `${prefix}-custom`,
    DBClusterIdentifier,
    CustomEndpointType: "ANY" as const,
  };
  return {
    dependencies: { subnets, group, password, cluster, instance },
    config: {
      ...fixed,
      StaticMembers: [member],
      Tags: { Name: prefix, stage: "one" },
    },
    changed: {
      ...fixed,
      ExcludedMembers: [member],
      Tags: { Name: prefix, stage: "two" },
    },
    drift: {
      ...fixed,
      CustomEndpointType: "READER" as const,
      ExcludedMembers: [member],
      Tags: { Name: prefix, added: "outside" },
    },
    timeout: 1200,
  };
}
