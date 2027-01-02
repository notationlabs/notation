import { EC2Vpc } from "src/resources/ec2";

export function example(prefix: string) {
  const vpc = new EC2Vpc("vpc", {
    config: { CidrBlock: "10.91.0.0/16", Tags: { Name: prefix } },
  });
  const subnet = {
    VpcId: vpc.outputRef("VpcId"),
    CidrBlock: "10.91.1.0/24",
  };
  return {
    dependencies: { vpc },
    config: {
      ...subnet,
      MapPublicIpOnLaunch: true,
      Tags: { Name: prefix },
    },
    changed: {
      ...subnet,
      PrivateDnsHostnameTypeOnLaunch: "resource-name" as const,
      EnableResourceNameDnsARecordOnLaunch: true,
      Tags: { Name: prefix, stage: "two" },
    },
    drift: {
      ...subnet,
      MapPublicIpOnLaunch: true,
      Tags: { Name: prefix },
    },
  };
}
