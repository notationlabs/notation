import { beforeEach, describe, expect, it, vi } from "vitest";
import { ResourceOperationPendingError } from "@notation/resource";
import { AwsError, AwsNetworkError } from "@notation/blueprints-aws-ec2";
import * as v from "valibot";
import { canonicalCidr, ipv4Cidr } from "src/resources/ec2/cidr";
import {
  EC2InternetGateway,
  EC2Route,
  EC2RouteTableAssociation,
  EC2SecurityGroupRule,
  EC2Subnet,
  EC2Vpc,
} from "src/resources/ec2";

const calls: [name: string, input: any][] = [];
let answers: Record<string, (input: any) => unknown>;

vi.mock("src/resources/ec2/client", () => ({
  ec2Client: () =>
    new Proxy(
      {},
      {
        get: (_, name: string) => async (input: unknown) => {
          calls.push([name, input]);
          return answers[name]?.(input) ?? {};
        },
      },
    ),
}));

function failure(code: string, kind: any, status = 400) {
  const details = { code, status };
  return new AwsError({
    service: "ec2",
    call: "Test",
    message: code,
    ...details,
    matched: { kind, ...details },
  });
}

const fails = (error: unknown) => () => {
  throw error;
};
const names = () => calls.map(([name]) => name);

beforeEach(() => {
  calls.length = 0;
  answers = {};
});

const vpc = new EC2Vpc("vpc", { config: { CidrBlock: "10.0.0.0/16" } });
const config = { CidrBlock: "10.0.0.0/16", EnableDnsHostnames: true };

describe("a create with a second call", () => {
  beforeEach(() => {
    answers.createVpc = () => ({ Vpc: { VpcId: "vpc-1" } });
  });

  it.each([
    ["the ID isn't known yet", failure("InvalidVpcID.NotFound", "not found")],
    ["EC2 limits the calls", failure("RequestLimitExceeded", "retry")],
    [
      "the reply is lost",
      new AwsNetworkError({ service: "ec2", call: "Test", message: "reset" }),
    ],
  ])("goes on with the same VPC when %s", async (_, error) => {
    answers.modifyVpcAttribute = fails(error);
    const pending = await vpc.create(config).catch((caught) => caught);
    expect(ResourceOperationPendingError.is(pending)).toBe(true);
    expect(pending.callbackContext).toMatchObject({ id: "vpc-1" });
    expect(names()).toEqual(["createVpc", "modifyVpcAttribute"]);

    delete answers.modifyVpcAttribute;
    await expect(vpc.create(config, pending.callbackContext)).resolves.toEqual({
      VpcId: "vpc-1",
    });
    expect(names().slice(2)).toEqual(["modifyVpcAttribute"]);
  });

  it("deletes the new VPC when EC2 refuses the second call", async () => {
    const refusal = failure("UnauthorizedOperation", "permission", 403);
    answers.modifyVpcAttribute = fails(refusal);
    await expect(vpc.create(config)).rejects.toBe(refusal);
    expect(calls.at(-1)).toEqual(["deleteVpc", { VpcId: "vpc-1" }]);
  });

  it("names the new VPC when it can't delete it", async () => {
    const refusal = failure("UnauthorizedOperation", "permission", 403);
    answers.modifyVpcAttribute = fails(refusal);
    answers.deleteVpc = fails(refusal);
    await expect(vpc.create(config)).rejects.toThrow(
      /created vpc-1.*delete it yourself/,
    );
  });

  it("keeps the new VPC when the error isn't from EC2", async () => {
    const lost = new Error("lost the deployment hold");
    answers.modifyVpcAttribute = fails(lost);
    await expect(vpc.create(config)).rejects.toBe(lost);
    expect(names()).not.toContain("deleteVpc");
  });

  it("stops looking for an ID that stays missing", async () => {
    const missing = failure("InvalidVpcID.NotFound", "not found");
    answers.createSubnet = fails(missing);
    const subnet = new EC2Subnet("subnet", { config: { VpcId: "vpc-0" } });
    const create = (waits: number) =>
      subnet.create({ VpcId: "vpc-0" }, { waits });
    await expect(create(0)).rejects.toThrow(/Waiting for EC2/);
    await expect(create(5)).rejects.toBe(missing);
  });
});

describe("a new subnet that gives its instances IPv6 addresses", () => {
  const params = {
    VpcId: "vpc-1",
    CidrBlock: "10.0.1.0/24",
    Ipv6CidrBlock: "2001:db8::/64",
    AssignIpv6AddressOnCreation: true,
  };
  const subnet = new EC2Subnet("subnet", { config: params });
  const missing = failure("InvalidSubnetID.NotFound", "not found");
  const reads: [string, () => unknown][] = [
    ["reports it as not found", fails(missing)],
    ["returns an empty list", () => ({ Subnets: [] })],
  ];

  beforeEach(() => {
    answers.createSubnet = () => ({ Subnet: { SubnetId: "subnet-1" } });
  });

  it.each(reads)("waits for it when EC2 %s", async (_, read) => {
    answers.describeSubnets = read;
    const pending = await subnet.create(params).catch((caught) => caught);
    expect(ResourceOperationPendingError.is(pending)).toBe(true);
    expect(pending.callbackContext).toMatchObject({ id: "subnet-1" });
    expect(names()).toEqual(["createSubnet", "describeSubnets"]);

    answers.describeSubnets = () => ({
      Subnets: [
        {
          Ipv6CidrBlockAssociationSet: [
            { Ipv6CidrBlockState: { State: "associated" } },
          ],
        },
      ],
    });
    await expect(
      subnet.create(params, pending.callbackContext),
    ).resolves.toEqual({ SubnetId: "subnet-1" });
    expect(names().filter((name) => name === "createSubnet")).toHaveLength(1);
    expect(names()).not.toContain("deleteSubnet");
  });

  it.each(reads)("deletes it when EC2 still %s", async (_, read) => {
    answers.describeSubnets = read;
    const last = { id: "subnet-1", waits: 5 };
    await expect(subnet.create(params, last)).rejects.toThrow(
      "The subnet was not found",
    );
    expect(calls.at(-1)).toEqual(["deleteSubnet", { SubnetId: "subnet-1" }]);

    answers.deleteSubnet = fails(missing);
    await expect(subnet.create(params, last)).rejects.toThrow(
      /created subnet-1.*delete it yourself/,
    );
  });
});

it("turns DNS hostnames off before DNS support", async () => {
  const patch = { EnableDnsSupport: false, EnableDnsHostnames: false };
  await vpc.update!({ VpcId: "vpc-1" }, patch, patch, {} as any);
  expect(calls.map(([, { VpcId, ...input }]) => Object.keys(input)[0])).toEqual(
    ["EnableDnsHostnames", "EnableDnsSupport"],
  );
});

it("moves an internet gateway to another VPC", async () => {
  answers.describeInternetGateways = () => ({
    InternetGateways: [
      { Attachments: [{ State: "available", VpcId: "vpc-1" }] },
    ],
  });
  const gateway = new EC2InternetGateway("gateway", { config: {} });
  const key = { InternetGatewayId: "igw-1" };
  const params = { VpcId: "vpc-2" };
  await gateway.update!(key, params, params, {} as any);
  expect(calls.slice(1)).toEqual([
    ["detachInternetGateway", { ...key, VpcId: "vpc-1" }],
    ["attachInternetGateway", { ...key, VpcId: "vpc-2" }],
  ]);
});

it("deletes an internet gateway whose VPC is already gone", async () => {
  answers.describeInternetGateways = () => ({
    InternetGateways: [
      { Attachments: [{ State: "available", VpcId: "vpc-1" }] },
    ],
  });
  answers.detachInternetGateway = fails(
    failure("InvalidVpcID.NotFound", "not found"),
  );
  const gateway = new EC2InternetGateway("gateway", { config: {} });
  await gateway.delete({ InternetGatewayId: "igw-1" }, {} as any);
  expect(names().at(-1)).toBe("deleteInternetGateway");
});

describe("a route", () => {
  const key = { RouteTableId: "rtb-1", Destination: "10.1.0.0/16" };
  const route = new EC2Route("route", {
    config: { ...key, GatewayId: "igw-1" },
  });
  const entry = {
    DestinationCidrBlock: "10.1.0.0/16",
    Origin: "CreateRoute",
    InstanceId: "i-1",
    NetworkInterfaceId: "eni-1",
  };
  const table = (Routes: object[]) => () => ({ RouteTables: [{ Routes }] });

  it("shows the target that the config uses for an instance", async () => {
    answers.describeRouteTables = table([entry]);
    const targets = (InstanceId: string | null, eni: string | null) => ({
      InstanceId,
      NetworkInterfaceId: eni,
      GatewayId: null,
    });
    await expect(route.read!(key)).resolves.toMatchObject(targets("i-1", null));
    await expect(
      route.read!(key, undefined, { ...key, NetworkInterfaceId: "eni-1" }),
    ).resolves.toMatchObject(targets(null, "eni-1"));
  });

  it("doesn't take a propagated route for its own", async () => {
    answers.describeRouteTables = table([
      { ...entry, Origin: "EnableVgwRoutePropagation" },
    ]);
    await expect(route.read!(key)).rejects.toThrow("The route was not found");
  });

  it("doesn't take over the same route, which EC2 would accept", async () => {
    answers.describeRouteTables = table([entry]);
    await expect(route.create({ ...key, InstanceId: "i-1" })).rejects.toThrow(
      "already has a route to 10.1.0.0/16",
    );
    expect(names()).toEqual(["describeRouteTables"]);
  });

  it.each([{}, { GatewayId: "igw-1", NatGatewayId: "nat-1" }])(
    "needs one target, not %j",
    async (targets) => {
      await expect(route.create({ ...key, ...targets })).rejects.toThrow(
        "exactly one target",
      );
      expect(calls).toEqual([]);
    },
  );
});

it("refuses a subnet that already has a route table", async () => {
  answers.describeRouteTables = () => ({
    RouteTables: [
      { Associations: [{ SubnetId: "subnet-1", RouteTableId: "rtb-9" }] },
    ],
  });
  const params = { SubnetId: "subnet-1", RouteTableId: "rtb-1" };
  const association = new EC2RouteTableAssociation("a", { config: params });
  await expect(association.create(params)).rejects.toThrow(
    "already uses the route table rtb-9",
  );
  expect(names()).toEqual(["describeRouteTables"]);
});

describe("a security group rule", () => {
  const https = {
    GroupId: "sg-1",
    IpProtocol: "tcp",
    FromPort: 443,
    ToPort: 443,
    CidrIpv4: "10.0.0.0/8",
  };
  const rule = new EC2SecurityGroupRule("rule", { config: https });

  // EC2 would open every port to the range.
  it.each([
    { ...https, ToPort: undefined },
    { ...https, IpProtocol: "-1" },
    { ...https, CidrIpv4: undefined },
    { ...https, CidrIpv6: "::/0" },
  ])("refuses %j before it calls EC2", async (params) => {
    await expect(rule.create(params)).rejects.toThrow();
    expect(calls).toEqual([]);
  });

  it("says that EC2 adds an outbound rule to each group", async () => {
    answers.authorizeSecurityGroupEgress = fails(
      failure("InvalidPermission.Duplicate", "already exists"),
    );
    await expect(rule.create({ ...https, IsEgress: true })).rejects.toThrow(
      "Each new group has an outbound rule",
    );
  });

  it("can't change from a range to a group in place", () => {
    const { CidrIpv4, ...rest } = https;
    const group = { ...rest, ReferencedGroupId: "sg-2" };
    const reject = (desired: typeof group | typeof https, replace = false) =>
      EC2SecurityGroupRule.rejectChange!(https, desired, { replace });
    expect(reject(group)).toContain("from CidrIpv4 to ReferencedGroupId");
    expect(reject(group, true)).toBeUndefined();
    expect(reject({ ...https, CidrIpv4: "10.1.0.0/16" })).toBeUndefined();
  });

  it("revokes the rule in its own direction", async () => {
    const key = { SecurityGroupRuleId: "sgr-1" };
    await rule.delete(key, { ...https, IsEgress: true } as any);
    await rule.delete(key, https as any);
    expect(names()).toEqual([
      "revokeSecurityGroupEgress",
      "revokeSecurityGroupIngress",
    ]);
  });
});

describe("an address range", () => {
  it.each([
    ["10.0.0.7/16", "10.0.0.0/16"],
    ["255.255.255.255/32", "255.255.255.255/32"],
    ["0.0.0.0/0", "0.0.0.0/0"],
    ["1.2.3.4/0", "0.0.0.0/0"],
    ["2001:DB8:0:0::1/32", "2001:db8::/32"],
    ["2001:db8::1:0:0:1/128", "2001:db8::1:0:0:1/128"],
    ["::/0", "::/0"],
    ["10.0.0.0", undefined],
    ["10.0.0.0/33", undefined],
    ["10.0.0.256/8", undefined],
    ["2001:db8::/129", undefined],
    ["pl-123", undefined],
  ])("%s is stored as %s", (cidr, stored) => {
    expect(canonicalCidr(cidr)).toBe(stored);
  });

  it("is refused in another form, with the right one", () => {
    const message = (cidr: string) =>
      v.safeParse(ipv4Cidr, cidr).issues?.[0].message;
    expect(message("10.0.0.0/16")).toBeUndefined();
    expect(message("10.0.0.7/16")).toContain("as 10.0.0.0/16");
    expect(message("::/0")).toContain("Expected an IPv4 range");
  });
});
