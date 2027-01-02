import { EC2SecurityGroup } from "src/resources/ec2";

// Nothing uses the group, so its rules open no port.
export function example(prefix: string) {
  const group = new EC2SecurityGroup("group", {
    config: { Description: "A Notation test", Tags: { Name: prefix } },
  });
  const GroupId = group.outputRef("GroupId");
  const https = {
    GroupId,
    IpProtocol: "tcp",
    FromPort: 443,
    ToPort: 443,
    CidrIpv4: "10.91.0.0/16",
    Description: "HTTPS",
    Tags: { Name: prefix },
  };
  return {
    dependencies: { group },
    config: https,
    // Without the ports and the description.
    changed: {
      GroupId,
      IpProtocol: "-1",
      CidrIpv4: "10.91.1.0/24",
      Tags: { Name: prefix, stage: "two" },
    },
    drift: https,
  };
}
