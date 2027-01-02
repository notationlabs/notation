import { afterEach, beforeEach, expect, it, vi } from "vitest";
import * as ec2 from "src/resources/ec2";
import { fakeDeploys, refusal } from "./fake-deploy";

vi.mock("src/resources/utils/wait", async (original) =>
  (await import("./short-waits")).shortWaits(original),
);

// Whole deploys, because the engine decides what replaces a resource.

type Name = Extract<keyof typeof ec2, `EC2${string}`>;
type Case = {
  name: Name;
  config: Record<string, unknown>;
  /** Params that EC2 can't change. */
  moved: Record<string, unknown>;
  create: [call: string, answer?: object];
  /** The answer of the read while the resource exists. */
  read: [call: string, answer: object];
  says: RegExp;
};

const vpc = { VpcId: "vpc-1" };
const otherVpc = { VpcId: "vpc-2" };
const acl = { NetworkAclId: "acl-1" };
const entry = { RuleAction: "allow", Protocol: "-1", CidrBlock: "10.0.0.0/8" };

const refused: Case[] = [
  {
    name: "EC2KeyPair",
    config: { KeyName: "laptop", PublicKeyMaterial: "ssh-ed25519 AAAA" },
    moved: { PublicKeyMaterial: "ssh-ed25519 BBBB" },
    create: ["ImportKeyPair", { KeyPairId: "key-1" }],
    read: ["DescribeKeyPairs", { KeyPairs: [{ KeyPairId: "key-1" }] }],
    says: /holders of the old key can't connect/,
  },
  {
    name: "EC2DhcpOptions",
    config: { DhcpConfigurations: [{ Key: "domain-name", Values: ["a"] }] },
    moved: { DhcpConfigurations: [{ Key: "domain-name", Values: ["b"] }] },
    create: ["CreateDhcpOptions", { DhcpOptions: { DhcpOptionsId: "dopt-1" } }],
    read: [
      "DescribeDhcpOptions",
      { DhcpOptions: [{ DhcpOptionsId: "dopt-1" }] },
    ],
    says: /without its DNS servers/,
  },
  {
    name: "EC2NetworkAcl",
    config: vpc,
    moved: otherVpc,
    create: ["CreateNetworkAcl", { NetworkAcl: acl }],
    read: ["DescribeNetworkAcls", { NetworkAcls: [acl] }],
    says: /cut off the subnets/,
  },
  {
    name: "EC2NetworkAclEntry",
    config: { ...acl, Egress: false, RuleNumber: 100, ...entry },
    moved: { RuleNumber: 200 },
    create: ["CreateNetworkAclEntry"],
    read: [
      "DescribeNetworkAcls",
      {
        NetworkAcls: [
          { ...acl, Entries: [{ Egress: false, RuleNumber: 100, ...entry }] },
        ],
      },
    ],
    says: /can cut off or allow traffic/,
  },
  {
    name: "EC2EgressOnlyInternetGateway",
    config: vpc,
    moved: otherVpc,
    create: [
      "CreateEgressOnlyInternetGateway",
      {
        EgressOnlyInternetGateway: { EgressOnlyInternetGatewayId: "eigw-1" },
      },
    ],
    read: [
      "DescribeEgressOnlyInternetGateways",
      {
        EgressOnlyInternetGateways: [{ EgressOnlyInternetGatewayId: "eigw-1" }],
      },
    ],
    says: /cut off the IPv6 traffic/,
  },
  {
    name: "EC2ManagedPrefixList",
    config: { PrefixListName: "a", AddressFamily: "IPv4", MaxEntries: 1 },
    moved: { AddressFamily: "IPv6" },
    create: ["CreateManagedPrefixList", { PrefixList: { PrefixListId: "pl" } }],
    read: [
      "DescribeManagedPrefixLists",
      {
        PrefixLists: [
          { PrefixListId: "pl", PrefixListName: "a", MaxEntries: 1 },
        ],
      },
    ],
    says: /another ID, and cut off the traffic/,
  },
  {
    name: "EC2NetworkInterface",
    config: { SubnetId: "subnet-1" },
    moved: { SubnetId: "subnet-2" },
    create: [
      "CreateNetworkInterface",
      { NetworkInterface: { NetworkInterfaceId: "eni-1" } },
    ],
    read: [
      "DescribeNetworkInterfaces",
      {
        NetworkInterfaces: [
          { NetworkInterfaceId: "eni-1", SourceDestCheck: true },
        ],
      },
    ],
    says: /lose its addresses/,
  },
  {
    name: "EC2VpcPeeringConnection",
    config: { ...vpc, PeerVpcId: "vpc-3" },
    moved: { PeerVpcId: "vpc-4" },
    create: [
      "CreateVpcPeeringConnection",
      { VpcPeeringConnection: { VpcPeeringConnectionId: "pcx-1" } },
    ],
    read: [
      "DescribeVpcPeeringConnections",
      {
        VpcPeeringConnections: [
          { VpcPeeringConnectionId: "pcx-1", Status: { Code: "active" } },
        ],
      },
    ],
    says: /accepts a new request/,
  },
  {
    name: "EC2FlowLog",
    config: { ResourceId: "vpc-1", ResourceType: "VPC", TrafficType: "ALL" },
    moved: { TrafficType: "REJECT" },
    create: ["CreateFlowLogs", { FlowLogIds: ["fl-1"] }],
    read: ["DescribeFlowLogs", { FlowLogs: [{ FlowLogId: "fl-1" }] }],
    says: /leave the traffic unrecorded/,
  },
  {
    name: "EC2DhcpOptionsAssociation",
    config: { ...vpc, DhcpOptionsId: "dopt-1" },
    moved: otherVpc,
    create: ["AssociateDhcpOptions"],
    read: [
      "DescribeVpcs",
      { Vpcs: [{ VpcId: "vpc-1", DhcpOptionsId: "dopt-1" }] },
    ],
    says: /without DHCP options/,
  },
  {
    name: "EC2VpcCidrBlockAssociation",
    config: { ...vpc, CidrBlock: "10.1.0.0/16" },
    moved: { CidrBlock: "10.2.0.0/16" },
    create: [
      "AssociateVpcCidrBlock",
      { CidrBlockAssociation: { AssociationId: "assoc-1" } },
    ],
    read: [
      "DescribeVpcs",
      {
        Vpcs: [
          {
            VpcId: "vpc-1",
            CidrBlockAssociationSet: [
              {
                AssociationId: "assoc-1",
                CidrBlock: "10.1.0.0/16",
                CidrBlockState: { State: "associated" },
              },
            ],
          },
        ],
      },
    ],
    says: /take its addresses from the VPC/,
  },
];

let answers: Record<string, (input: any) => unknown>;
let deploys: ReturnType<typeof fakeDeploys>;

beforeEach(() => {
  answers = {};
  const classes = [
    ...refused.map(({ name }) => ec2[name]),
    ec2.EC2PlacementGroup,
  ];
  deploys = fakeDeploys("ec2", "EC2Client", answers, classes as any[]);
});
afterEach(() => deploys.close());

const declare = (name: Name, config: object) => () =>
  void new (ec2[name] as any)("subject", { config });

it.each(refused)(
  "refuses to replace $name, and keeps it",
  async ({ name, config, moved, create, read, says }) => {
    let made = false;
    answers[create[0]] = () => {
      made = true;
      return create[1];
    };
    // Before the create, EC2 has the VPC, but nothing in it.
    answers[read[0]] = () => (made ? read[1] : { Vpcs: [vpc] });
    await deploys.deploy(declare(name, config));
    expect(deploys.calls()).toEqual([create[0]]);

    const changed = declare(name, { ...config, ...moved });
    await expect(deploys.deploy(changed)).rejects.toThrow(says);
    expect(deploys.calls()).toEqual([create[0]]);
    expect(await deploys.record("subject")).toMatchObject({ params: config });

    // Deploy can still change it in place or delete it.
    const type: any = ec2[name];
    expect(type.untested).toBeFalsy();
    expect(type.rejectChange(config, config, { replace: false })).toBe(
      undefined,
    );
    expect(type.rejectChange(config, undefined, { replace: false })).toBe(
      undefined,
    );
  },
);

const group = (Strategy: string) =>
  declare("EC2PlacementGroup", { GroupName: "orders", Strategy });

it("replaces a placement group that nothing uses", async () => {
  let groups: any[] = [];
  answers.DescribePlacementGroups = () => ({ PlacementGroups: groups });
  answers.CreatePlacementGroup = (input) => {
    groups = [{ ...input, GroupId: "pg-1", State: "available" }];
  };
  answers.DeletePlacementGroup = () => {
    groups = [];
  };
  await deploys.deploy(group("spread"));
  await deploys.deploy(group("cluster"));
  expect(deploys.calls()).toEqual([
    "CreatePlacementGroup",
    "DeletePlacementGroup",
    "CreatePlacementGroup",
  ]);
  expect(groups).toMatchObject([{ Strategy: "cluster" }]);
});

it("keeps a placement group that has instances", async () => {
  let groups: any[] = [];
  answers.DescribePlacementGroups = () => ({ PlacementGroups: groups });
  answers.CreatePlacementGroup = (input) => {
    groups = [{ ...input, GroupId: "pg-1", State: "available" }];
  };
  answers.DeletePlacementGroup = () => {
    throw refusal("InvalidPlacementGroup.InUse");
  };
  await deploys.deploy(group("spread"));
  await expect(deploys.deploy(group("cluster"))).rejects.toThrow(/InUse/);
  expect(groups).toMatchObject([{ Strategy: "spread" }]);
  expect(await deploys.record("subject")).toBeDefined();
});
