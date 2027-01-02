import { EC2NetworkAcl, EC2Vpc } from "src/resources/ec2";

export function example(prefix: string) {
  const Tags = { Name: prefix };
  const vpc = new EC2Vpc("vpc", {
    config: { CidrBlock: "10.91.0.0/16", Tags },
  });
  const acl = new EC2NetworkAcl("acl", {
    config: { VpcId: vpc.outputRef("VpcId"), Tags },
  });
  const key = {
    NetworkAclId: acl.outputRef("NetworkAclId"),
    Egress: false,
    RuleNumber: 100,
  };
  const https = {
    ...key,
    Protocol: "6",
    CidrBlock: "10.0.0.0/8",
    PortRange: { From: 443, To: 443 },
  };
  return {
    dependencies: { vpc, acl },
    config: { ...https, RuleAction: "allow" as const },
    // Also replaces the ports with a type, and the range with an IPv6 one.
    changed: {
      ...key,
      Protocol: "58",
      RuleAction: "deny" as const,
      Ipv6CidrBlock: "2001:db8::/32",
      IcmpTypeCode: { Type: 128, Code: -1 },
    },
    drift: {
      ...key,
      Protocol: "-1",
      RuleAction: "deny" as const,
      CidrBlock: "10.91.0.0/16",
    },
  };
}
