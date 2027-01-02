import { EC2RouteTable, EC2Subnet, EC2Vpc } from "src/resources/ec2";

export function example(prefix: string) {
  const Tags = { Name: prefix };
  const vpc = new EC2Vpc("vpc", {
    config: { CidrBlock: "10.91.0.0/16", Tags },
  });
  const VpcId = vpc.outputRef("VpcId");
  const subnet = new EC2Subnet("subnet", {
    config: { VpcId, CidrBlock: "10.91.1.0/24", Tags },
  });
  const first = new EC2RouteTable("first", { config: { VpcId, Tags } });
  const second = new EC2RouteTable("second", { config: { VpcId, Tags } });
  const use = (table: typeof first) => ({
    SubnetId: subnet.outputRef("SubnetId"),
    RouteTableId: table.outputRef("RouteTableId"),
  });
  return {
    dependencies: { subnet, first, second },
    config: use(first),
    changed: use(second),
    drift: use(first),
  };
}
