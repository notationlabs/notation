import { defaultVpc } from "../default-vpc";

const { subnetIds } = await defaultVpc();

// A subnet group is free, and no database uses this one. RDS returns the
// subnets in the reverse order of their IDs, whatever order the request had. So
// the config has them in the order of their IDs, and the second deploy of the
// test checks that the other order is no change.
export function example(prefix: string) {
  const config = (count: number, stage: string) => ({
    DBSubnetGroupName: prefix,
    DBSubnetGroupDescription: `Notation test ${stage}`,
    Subnets: subnetIds
      .slice(0, count)
      .map((SubnetIdentifier) => ({ SubnetIdentifier })),
    Tags: { Name: prefix, stage },
  });
  const drift = config(3, "outside");
  return {
    config: config(3, "one"),
    // The test reads the drift without this config, so in the order of RDS.
    drift: { ...drift, Subnets: drift.Subnets.reverse() },
    changed: config(2, "two"),
  };
}
