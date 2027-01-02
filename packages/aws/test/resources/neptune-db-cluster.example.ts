import { NeptuneDBSubnetGroup } from "src/resources/neptune";
import { databaseSubnets } from "../databases";
import { closedGroup } from "../network";

/** A cluster without instances only costs its storage, which is empty. */
export function example(prefix: string) {
  const subnets = new NeptuneDBSubnetGroup("subnets", {
    config: {
      DBSubnetGroupName: prefix,
      DBSubnetGroupDescription: "A Notation test",
      SubnetIds: databaseSubnets,
    },
  });
  const one = closedGroup("one", prefix);
  const two = closedGroup("two", prefix);
  const fixed = {
    DBClusterIdentifier: prefix,
    Engine: "neptune" as const,
    StorageEncrypted: true,
    DBSubnetGroupName: subnets.outputRef("DBSubnetGroupName"),
    SkipFinalSnapshot: true,
    DeletionProtection: false,
  };
  return {
    dependencies: { subnets, one, two },
    config: {
      ...fixed,
      BackupRetentionPeriod: 1,
      EnableIAMDatabaseAuthentication: false,
      VpcSecurityGroupIds: [one.outputRef("GroupId")],
      PreferredMaintenanceWindow: "sun:03:00-sun:04:00",
      Tags: { Name: prefix, stage: "one" },
    },
    changed: {
      ...fixed,
      BackupRetentionPeriod: 2,
      EnableIAMDatabaseAuthentication: true,
      VpcSecurityGroupIds: [two.outputRef("GroupId")],
      PreferredMaintenanceWindow: "mon:03:00-mon:04:00",
      Tags: { Name: prefix, stage: "two" },
    },
    drift: {
      ...fixed,
      BackupRetentionPeriod: 3,
      EnableIAMDatabaseAuthentication: true,
      VpcSecurityGroupIds: [one.outputRef("GroupId"), two.outputRef("GroupId")],
      PreferredMaintenanceWindow: "tue:03:00-tue:04:00",
      Tags: { Name: prefix, added: "outside" },
    },
    writeOnly: ["SkipFinalSnapshot" as const],
    timeout: 1200,
  };
}
