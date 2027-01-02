import { NeptuneDBCluster, NeptuneDBSubnetGroup } from "src/resources/neptune";
import { databaseSubnets } from "../databases";

export function example(prefix: string) {
  const subnets = new NeptuneDBSubnetGroup("subnets", {
    config: {
      DBSubnetGroupName: prefix,
      DBSubnetGroupDescription: "A Notation test",
      SubnetIds: databaseSubnets,
    },
  });
  const cluster = new NeptuneDBCluster("cluster", {
    config: {
      DBClusterIdentifier: prefix,
      Engine: "neptune",
      StorageEncrypted: true,
      DBSubnetGroupName: subnets.outputRef("DBSubnetGroupName"),
      SkipFinalSnapshot: true,
      DeletionProtection: false,
    },
  });
  const fixed = {
    DBInstanceIdentifier: prefix,
    DBClusterIdentifier: cluster.outputRef("DBClusterIdentifier"),
    Engine: "neptune" as const,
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
