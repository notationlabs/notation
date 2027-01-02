import { defaultVpc } from "../default-vpc";

const { subnetIds } = await defaultVpc();

// A subnet group is free, and no database uses this one. RDS returned the
// subnets in the reverse order of their IDs, whatever order the request had.
export function example(prefix: string) {
  const config = (count: number, stage: string) => ({
    DBSubnetGroupName: prefix,
    DBSubnetGroupDescription: `Notation test ${stage}`,
    Subnets: subnetIds
      .slice(0, count)
      .reverse()
      .map((SubnetIdentifier) => ({ SubnetIdentifier })),
    Tags: { Name: prefix, stage },
  });
  return {
    config: config(3, "one"),
    drift: config(3, "outside"),
    changed: config(2, "two"),
  };
}
