import { rdsSubnetGroup } from "../databases";
import { closedGroup } from "../network";
import { randomPassword } from "../password";

/** A cluster without instances only costs its storage, which is empty. */
export function example(prefix: string) {
  const subnets = rdsSubnetGroup(prefix);
  const one = closedGroup("one", prefix);
  const two = closedGroup("two", prefix);
  const oldPassword = randomPassword("old");
  const newPassword = randomPassword("new");
  const fixed = {
    DBClusterIdentifier: prefix,
    Engine: "aurora-postgresql" as const,
    StorageEncrypted: true,
    DBSubnetGroupName: subnets.outputRef("DBSubnetGroupName"),
    MasterUsername: "shop",
    SkipFinalSnapshot: true,
    DeletionProtection: false,
  };
  return {
    dependencies: { subnets, one, two, oldPassword, newPassword },
    config: {
      ...fixed,
      MasterUserPassword: oldPassword.credentials.value,
      BackupRetentionPeriod: 1,
      VpcSecurityGroupIds: [one.outputRef("GroupId")],
      PreferredMaintenanceWindow: "sun:03:00-sun:04:00",
      ServerlessV2ScalingConfiguration: { MinCapacity: 0.5, MaxCapacity: 1 },
      Tags: { Name: prefix, stage: "one" },
    },
    changed: {
      ...fixed,
      MasterUserPassword: newPassword.credentials.value,
      BackupRetentionPeriod: 2,
      VpcSecurityGroupIds: [two.outputRef("GroupId")],
      PreferredMaintenanceWindow: "mon:03:00-mon:04:00",
      ServerlessV2ScalingConfiguration: { MinCapacity: 1, MaxCapacity: 2 },
      Tags: { Name: prefix, stage: "two" },
    },
    drift: {
      ...fixed,
      MasterUserPassword: newPassword.credentials.value,
      BackupRetentionPeriod: 3,
      VpcSecurityGroupIds: [one.outputRef("GroupId"), two.outputRef("GroupId")],
      PreferredMaintenanceWindow: "tue:03:00-tue:04:00",
      ServerlessV2ScalingConfiguration: { MinCapacity: 0.5, MaxCapacity: 3 },
      Tags: { Name: prefix, added: "outside" },
    },
    writeOnly: ["SkipFinalSnapshot" as const],
    timeout: 1200,
  };
}
