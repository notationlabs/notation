import { rdsSubnetGroup } from "../databases";
import { closedGroup } from "../network";
import { randomPassword } from "../password";

export function example(prefix: string) {
  const subnets = rdsSubnetGroup(prefix);
  const one = closedGroup("one", prefix);
  const two = closedGroup("two", prefix);
  const oldPassword = randomPassword("old");
  const newPassword = randomPassword("new");
  const fixed = {
    DBInstanceIdentifier: prefix,
    Engine: "postgres" as const,
    DBInstanceClass: "db.t4g.micro",
    AllocatedStorage: 20,
    StorageType: "gp3" as const,
    StorageEncrypted: true,
    DBSubnetGroupName: subnets.outputRef("DBSubnetGroupName"),
    PubliclyAccessible: false,
    MasterUsername: "shop",
    SkipFinalSnapshot: true,
    DeletionProtection: false,
  };
  return {
    dependencies: { subnets, one, two, oldPassword, newPassword },
    config: {
      ...fixed,
      MasterUserPassword: oldPassword.credentials.value,
      // Without backups, the database is ready sooner.
      BackupRetentionPeriod: 0,
      DeleteAutomatedBackups: true,
      VpcSecurityGroupIds: [one.outputRef("GroupId")],
      PreferredMaintenanceWindow: "sun:03:00-sun:04:00",
      Tags: { Name: prefix, stage: "one" },
    },
    changed: {
      ...fixed,
      MasterUserPassword: newPassword.credentials.value,
      BackupRetentionPeriod: 1,
      VpcSecurityGroupIds: [two.outputRef("GroupId")],
      PreferredMaintenanceWindow: "mon:03:00-mon:04:00",
      CopyTagsToSnapshot: true,
      Tags: { Name: prefix, stage: "two" },
    },
    drift: {
      ...fixed,
      MasterUserPassword: newPassword.credentials.value,
      BackupRetentionPeriod: 2,
      VpcSecurityGroupIds: [one.outputRef("GroupId"), two.outputRef("GroupId")],
      PreferredMaintenanceWindow: "tue:03:00-tue:04:00",
      CopyTagsToSnapshot: false,
      Tags: { Name: prefix, added: "outside" },
    },
    // Another create takes about a quarter of an hour.
    recreate: false,
    // RDS never returns these. They only say what happens on a delete.
    writeOnly: [
      "SkipFinalSnapshot" as const,
      "DeleteAutomatedBackups" as const,
    ],
    timeout: 1800,
  };
}
