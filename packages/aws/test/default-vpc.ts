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
  return { VpcId, subnetIds: Subnets.map((subnet) => subnet.SubnetId!).sort() };
}
