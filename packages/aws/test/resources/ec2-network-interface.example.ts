import {
  EC2SecurityGroup,
  EC2Subnet,
  EC2Vpc,
  EC2VpcCidrBlockAssociation,
} from "src/resources/ec2";

export function example(prefix: string) {
  const Tags = { Name: prefix };
  const vpc = new EC2Vpc("vpc", {
    config: { CidrBlock: "10.91.0.0/16", Tags },
  });
  const VpcId = vpc.outputRef("VpcId");
  const subnet = new EC2Subnet("subnet", {
    config: { VpcId, CidrBlock: "10.91.1.0/24", Tags },
  });
  const group = (id: string) =>
    new EC2SecurityGroup(id, {
      config: { VpcId, Description: "A Notation test", Tags },
    });
  const one = group("one");
  const two = group("two");
  const fixed = {
    SubnetId: subnet.outputRef("SubnetId"),
    PrivateIpAddress: "10.91.1.10",
  };
  return {
    dependencies: { one, two },
    config: {
      ...fixed,
      Description: "created",
      Groups: [two.outputRef("GroupId"), one.outputRef("GroupId")],
      SecondaryPrivateIpAddresses: ["10.91.1.12", "10.91.1.11"],
      SourceDestCheck: false,
      ConnectionTrackingSpecification: { TcpEstablishedTimeout: 600 },
      Tags: { Name: prefix, stage: "one" },
    },
    changed: {
      ...fixed,
      Description: "changed",
      Groups: [one.outputRef("GroupId")],
      SecondaryPrivateIpAddresses: ["10.91.1.13", "10.91.1.12"],
      Ipv4Prefixes: ["10.91.1.32/28"],
      ConnectionTrackingSpecification: {
        TcpEstablishedTimeout: 700,
        UdpTimeout: 40,
      },
      Tags: { Name: prefix, stage: "two" },
    },
    drift: {
      ...fixed,
      Description: "outside",
      Groups: [two.outputRef("GroupId")],
      SecondaryPrivateIpAddresses: ["10.91.1.14"],
      Ipv4Prefixes: ["10.91.1.48/28"],
      SourceDestCheck: false,
      ConnectionTrackingSpecification: {
        TcpEstablishedTimeout: 800,
        UdpTimeout: 50,
      },
      Tags: { Name: prefix, added: "outside" },
    },
  };
}

/** Gives the interface IPv6 addresses from a range that Amazon chooses. */
export function ipv6Example(prefix: string) {
  const Tags = { Name: prefix };
  const vpc = new EC2Vpc("vpc", {
    config: { CidrBlock: "10.91.0.0/16", Tags },
  });
  const VpcId = vpc.outputRef("VpcId");
  const range = new EC2VpcCidrBlockAssociation("range", {
    config: { VpcId, AmazonProvidedIpv6CidrBlock: true },
  });
  // The range ends in ::/56.
  const within = (end: string) =>
    range
      .outputRef("AssociatedCidrBlock")
      .map((cidr) => cidr!.replace("::/56", end));
  const subnet = new EC2Subnet("subnet", {
    config: {
      VpcId,
      CidrBlock: "10.91.1.0/24",
      Ipv6CidrBlock: within("::/64"),
      Tags,
    },
  });
  const SubnetId = subnet.outputRef("SubnetId");
  return {
    dependencies: { range, subnet },
    config: { SubnetId, Ipv6Addresses: [within("::10"), within("::11")] },
    changed: {
      SubnetId,
      Ipv6Addresses: [within("::12"), within("::11")],
      Ipv6Prefixes: [within(":1::/80")],
      EnablePrimaryIpv6: true,
    },
    drift: {
      SubnetId,
      Ipv6Addresses: [within("::12"), within("::11"), within("::13")],
      Ipv6Prefixes: [within(":2::/80")],
      EnablePrimaryIpv6: true,
    },
  };
}
