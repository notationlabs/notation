import { DocDBCluster, DocDBSubnetGroup } from "src/resources/docdb";
import { databaseSubnets } from "../databases";
import { randomPassword } from "../password";

export function example(prefix: string) {
  const subnets = new DocDBSubnetGroup("subnets", {
    config: {
      DBSubnetGroupName: prefix,
      DBSubnetGroupDescription: "A Notation test",
      SubnetIds: databaseSubnets,
    },
  });
  const password = randomPassword("password");
  const cluster = new DocDBCluster("cluster", {
    config: {
      DBClusterIdentifier: prefix,
      Engine: "docdb",
      StorageEncrypted: true,
      DBSubnetGroupName: subnets.outputRef("DBSubnetGroupName"),
      MasterUsername: "shop",
      MasterUserPassword: password.credentials.value,
      DeletionProtection: false,
    },
  });
  const fixed = {
    DBInstanceIdentifier: prefix,
    DBClusterIdentifier: cluster.outputRef("DBClusterIdentifier"),
    Engine: "docdb",
    DBInstanceClass: "db.t4g.medium",
  };
  return {
    dependencies: { cluster },
    config: {
      ...fixed,
      PreferredMaintenanceWindow: "sun:03:00-sun:04:00",
      PromotionTier: 1,
      Tags: { Name: prefix, stage: "one" },
    },
    changed: {
      ...fixed,
      PreferredMaintenanceWindow: "mon:03:00-mon:04:00",
      PromotionTier: 2,
      Tags: { Name: prefix, stage: "two" },
    },
    drift: {
      ...fixed,
      PreferredMaintenanceWindow: "tue:03:00-tue:04:00",
      PromotionTier: 3,
      Tags: { Name: prefix, added: "outside" },
    },
    // Another create takes about ten minutes.
    recreate: false,
    timeout: 1800,
  };
}
