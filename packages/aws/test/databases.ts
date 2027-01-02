import { RDSDBSubnetGroup } from "src/resources/rds";
import { defaultVpc } from "./default-vpc";

const { subnetIds } = await defaultVpc();

/** The IDs of the subnets in which a test starts a database. */
export const databaseSubnets = subnetIds.slice(0, 3);

export const rdsSubnetGroup = (prefix: string) =>
  new RDSDBSubnetGroup("subnets", {
    config: {
      DBSubnetGroupName: prefix,
      DBSubnetGroupDescription: "A Notation test",
      Subnets: databaseSubnets.map((SubnetIdentifier) => ({
        SubnetIdentifier,
      })),
      Tags: { Name: prefix },
    },
  });
