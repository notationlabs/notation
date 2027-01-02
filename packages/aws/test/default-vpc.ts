import { ec2Client } from "src/resources/ec2/client";

/**
 * The default VPC of the account and its default subnets, one for each
 * Availability Zone. Tests only refer to them, and never change them.
 */
export async function defaultVpc() {
  const { Subnets = [] } = await ec2Client().describeSubnets({
    Filters: [{ Name: "default-for-az", Values: ["true"] }],
  });
  const VpcId = Subnets[0]?.VpcId;
  if (!VpcId || Subnets.length < 3) {
    throw new Error("The tests need a default VPC with at least 3 subnets.");
  }
  // The oldest zones come first, because a new zone lacks some services.
  const zoneOf = (subnet: (typeof Subnets)[number]) => subnet.AvailabilityZone!;
  const subnetIds = Subnets.sort((a, b) =>
    zoneOf(a).localeCompare(zoneOf(b)),
  ).map((subnet) => subnet.SubnetId!);
  return { VpcId, subnetIds };
}

/** The default security group of the default VPC. */
export async function defaultSecurityGroup(VpcId: string) {
  const { SecurityGroups } = await ec2Client().describeSecurityGroups({
    Filters: [
      { Name: "vpc-id", Values: [VpcId] },
      { Name: "group-name", Values: ["default"] },
    ],
  });
  const GroupId = SecurityGroups?.[0]?.GroupId;
  if (!GroupId) throw new Error("The VPC has no default security group.");
  return GroupId;
}
