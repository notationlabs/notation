import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  EC2CustomerGateway,
  EC2Ipam,
  EC2IpamPool,
  EC2ManagedPrefixList,
  EC2NetworkAclEntry,
  EC2NetworkInterface,
  EC2TransitGatewayRoute,
  EC2TransitGatewayVpcAttachment,
  EC2VolumeAttachment,
  EC2VpcCidrBlockAssociation,
  EC2VpcEndpointService,
  EC2VpnConnection,
} from "src/resources/ec2";
import { fakeDeploys, refusal } from "./fake-deploy";

vi.mock("src/resources/utils/wait", async (original) =>
  (await import("./short-waits")).shortWaits(original),
);

// Whole deploys, because the engine decides what is drift, what an interrupted
// create owns, and what the state holds.

const classes = [
  EC2CustomerGateway,
  EC2Ipam,
  EC2IpamPool,
  EC2ManagedPrefixList,
  EC2NetworkAclEntry,
  EC2NetworkInterface,
  EC2TransitGatewayRoute,
  EC2TransitGatewayVpcAttachment,
  EC2VolumeAttachment,
  EC2VpcCidrBlockAssociation,
  EC2VpcEndpointService,
  EC2VpnConnection,
];
const SECRET = "pre-shared-key-of-the-tunnel";

/** What the fake EC2 holds. `found` is undefined after a delete. */
let found: any;
let answers: Record<string, (input: any) => unknown>;
let deploys: ReturnType<typeof fakeDeploys>;

const lostReply = () =>
  Object.assign(new Error("socket hang up"), { code: "ECONNRESET" });

/** Answers a create, the reads and a delete as EC2 does for one resource. */
function serve(
  calls: { create: string; read: string; delete: string; change?: string },
  list: string,
  made: (input: any) => any,
  answer: (made: any) => unknown = () => ({}),
) {
  answers[calls.create] = (input) => {
    found = made(input);
    return answer(found);
  };
  answers[calls.read] = () => ({ [list]: found ? [found] : [] });
  answers[calls.delete] = () => {
    found = undefined;
  };
}

beforeEach(() => {
  found = undefined;
  answers = {};
  deploys = fakeDeploys("ec2", "EC2Client", answers, classes);
});
afterEach(() => deploys.close());

type Case = {
  name: string;
  declare: () => void;
  serve: () => void;
  /** The calls of the create, and of the delete. */
  writes: [string[], string[]];
};

const cases: Case[] = [
  {
    name: "EC2VolumeAttachment",
    declare: () => {
      const config = { VolumeId: "vol-1", InstanceId: "i-1", Device: "sdh" };
      new EC2VolumeAttachment("subject", { config });
    },
    serve: () => {
      const volume: any = { VolumeId: "vol-1", State: "available" };
      answers.DescribeVolumes = () => ({ Volumes: [volume] });
      answers.AttachVolume = (input) => {
        volume.Attachments = [{ ...input, State: "attached" }];
      };
      answers.DetachVolume = () => {
        volume.Attachments = [];
      };
    },
    writes: [["AttachVolume"], ["DetachVolume"]],
  },
  {
    name: "EC2NetworkInterface",
    declare: () => {
      const config = {
        SubnetId: "subnet-1",
        Groups: ["sg-2", "sg-1"],
        SecondaryPrivateIpAddresses: ["10.0.0.5"],
      };
      new EC2NetworkInterface("subject", { config });
    },
    serve: () => {
      serve(
        {
          create: "CreateNetworkInterface",
          read: "DescribeNetworkInterfaces",
          delete: "DeleteNetworkInterface",
        },
        "NetworkInterfaces",
        () => ({
          NetworkInterfaceId: "eni-1",
          SourceDestCheck: true,
          Groups: [{ GroupId: "sg-1" }, { GroupId: "sg-2" }],
          PrivateIpAddress: "10.0.0.4",
          PrivateIpAddresses: [{ Primary: true, PrivateIpAddress: "10.0.0.4" }],
        }),
        (made) => ({ NetworkInterface: made }),
      );
      answers.AssignPrivateIpAddresses = ({ PrivateIpAddresses }) => {
        for (const PrivateIpAddress of PrivateIpAddresses) {
          found.PrivateIpAddresses.push({ Primary: false, PrivateIpAddress });
        }
      };
    },
    writes: [
      ["CreateNetworkInterface", "AssignPrivateIpAddresses"],
      ["DeleteNetworkInterface"],
    ],
  },
  {
    name: "EC2ManagedPrefixList",
    declare: () => {
      const config = {
        PrefixListName: "offices",
        AddressFamily: "IPv4" as const,
        MaxEntries: 2,
        Entries: [{ Cidr: "10.2.0.0/16" }, { Cidr: "10.1.0.0/16" }],
      };
      new EC2ManagedPrefixList("subject", { config });
    },
    serve: () => {
      serve(
        {
          create: "CreateManagedPrefixList",
          read: "DescribeManagedPrefixLists",
          delete: "DeleteManagedPrefixList",
        },
        "PrefixLists",
        (input) => ({
          ...input,
          PrefixListId: "pl-1",
          State: "create-complete",
          Version: 1,
        }),
        (PrefixList) => ({ PrefixList }),
      );
      answers.GetManagedPrefixListEntries = () => ({
        Entries: found.Entries.toReversed(),
      });
    },
    writes: [["CreateManagedPrefixList"], ["DeleteManagedPrefixList"]],
  },
  {
    name: "EC2NetworkAclEntry",
    declare: () => {
      const config = {
        NetworkAclId: "acl-1",
        Egress: true,
        RuleNumber: 100,
        Protocol: "-1",
        RuleAction: "allow" as const,
        CidrBlock: "0.0.0.0/0",
      };
      new EC2NetworkAclEntry("subject", { config });
    },
    serve: () => {
      const Entries: any[] = [];
      answers.DescribeNetworkAcls = () => ({ NetworkAcls: [{ Entries }] });
      answers.CreateNetworkAclEntry = (input) => void Entries.push(input);
      answers.DeleteNetworkAclEntry = () => void Entries.pop();
    },
    writes: [["CreateNetworkAclEntry"], ["DeleteNetworkAclEntry"]],
  },
  {
    name: "EC2VpcEndpointService",
    declare: () => {
      const config = {
        NetworkLoadBalancerArns: ["nlb-1"],
        AllowedPrincipals: ["arn:aws:iam::123456789012:root"],
      };
      new EC2VpcEndpointService("subject", { config });
    },
    serve: () => {
      const AllowedPrincipals: any[] = [];
      serve(
        {
          create: "CreateVpcEndpointServiceConfiguration",
          read: "DescribeVpcEndpointServiceConfigurations",
          delete: "DeleteVpcEndpointServiceConfigurations",
        },
        "ServiceConfigurations",
        (input) => ({
          ...input,
          ServiceId: "vpce-svc-1",
          ServiceState: "Available",
          SupportedRegions: [{ Region: "us-east-1" }],
        }),
        (ServiceConfiguration) => ({ ServiceConfiguration }),
      );
      answers.DescribeVpcEndpointServicePermissions = () => ({
        AllowedPrincipals,
      });
      answers.ModifyVpcEndpointServicePermissions = (input) => {
        for (const Principal of input.AddAllowedPrincipals) {
          AllowedPrincipals.push({ Principal });
        }
      };
    },
    writes: [
      [
        "CreateVpcEndpointServiceConfiguration",
        "ModifyVpcEndpointServicePermissions",
      ],
      ["DeleteVpcEndpointServiceConfigurations"],
    ],
  },
  {
    name: "EC2VpcCidrBlockAssociation",
    declare: () => {
      const config = { VpcId: "vpc-1", CidrBlock: "10.1.0.0/16" };
      new EC2VpcCidrBlockAssociation("subject", { config });
    },
    serve: () => {
      const vpc: any = { VpcId: "vpc-1", CidrBlockAssociationSet: [] };
      answers.DescribeVpcs = () => ({ Vpcs: [vpc] });
      answers.AssociateVpcCidrBlock = ({ CidrBlock }) => {
        const CidrBlockAssociation = {
          AssociationId: "vpc-cidr-1",
          CidrBlock,
          CidrBlockState: { State: "associated" },
        };
        vpc.CidrBlockAssociationSet.push(CidrBlockAssociation);
        return { CidrBlockAssociation };
      };
      answers.DisassociateVpcCidrBlock = () => {
        vpc.CidrBlockAssociationSet = [];
      };
    },
    writes: [["AssociateVpcCidrBlock"], ["DisassociateVpcCidrBlock"]],
  },
  {
    name: "EC2CustomerGateway",
    declare: () => {
      const config = { Type: "ipsec.1" as const, IpAddress: "192.0.2.1" };
      new EC2CustomerGateway("subject", { config });
    },
    serve: () =>
      serve(
        {
          create: "CreateCustomerGateway",
          read: "DescribeCustomerGateways",
          delete: "DeleteCustomerGateway",
        },
        "CustomerGateways",
        (input) => ({
          ...input,
          CustomerGatewayId: "cgw-1",
          State: "available",
          BgpAsn: "65000",
        }),
        (CustomerGateway) => ({ CustomerGateway }),
      ),
    writes: [["CreateCustomerGateway"], ["DeleteCustomerGateway"]],
  },
  {
    name: "EC2VpnConnection",
    declare: () => {
      const config = {
        Type: "ipsec.1" as const,
        CustomerGatewayId: "cgw-1",
        TransitGatewayId: "tgw-1",
        TunnelOptions: [{ StartupAction: "start" as const }],
      };
      new EC2VpnConnection("subject", { config });
    },
    serve: () =>
      serve(
        {
          create: "CreateVpnConnection",
          read: "DescribeVpnConnections",
          delete: "DeleteVpnConnection",
        },
        "VpnConnections",
        (input) => ({
          ...input,
          VpnConnectionId: "vpn-1",
          State: "available",
          CustomerGatewayConfiguration: `<key>${SECRET}</key>`,
          Options: { TunnelOptions: [{ PreSharedKey: SECRET }] },
        }),
        (VpnConnection) => ({ VpnConnection }),
      ),
    writes: [["CreateVpnConnection"], ["DeleteVpnConnection"]],
  },
  {
    name: "EC2TransitGatewayVpcAttachment",
    declare: () => {
      const config = {
        TransitGatewayId: "tgw-1",
        VpcId: "vpc-1",
        SubnetIds: ["subnet-2", "subnet-1"],
        Options: { ApplianceModeSupport: "enable" as const },
      };
      new EC2TransitGatewayVpcAttachment("subject", { config });
    },
    serve: () =>
      serve(
        {
          create: "CreateTransitGatewayVpcAttachment",
          read: "DescribeTransitGatewayVpcAttachments",
          delete: "DeleteTransitGatewayVpcAttachment",
        },
        "TransitGatewayVpcAttachments",
        (input) => ({
          ...input,
          SubnetIds: input.SubnetIds.toReversed(),
          Options: { ...input.Options, DnsSupport: "enable" },
          TransitGatewayAttachmentId: "tgw-attach-1",
          State: "available",
        }),
        (made) => ({ TransitGatewayVpcAttachment: made }),
      ),
    writes: [
      ["CreateTransitGatewayVpcAttachment"],
      ["DeleteTransitGatewayVpcAttachment"],
    ],
  },
  {
    name: "EC2TransitGatewayRoute",
    declare: () => {
      const config = {
        TransitGatewayRouteTableId: "tgw-rtb-1",
        DestinationCidrBlock: "10.1.0.0/16",
        TransitGatewayAttachmentId: "tgw-attach-1",
      };
      new EC2TransitGatewayRoute("subject", { config });
    },
    serve: () =>
      serve(
        {
          create: "CreateTransitGatewayRoute",
          read: "SearchTransitGatewayRoutes",
          delete: "DeleteTransitGatewayRoute",
        },
        "Routes",
        (input) => ({
          DestinationCidrBlock: input.DestinationCidrBlock,
          Type: "static",
          State: "active",
          TransitGatewayAttachments: [
            { TransitGatewayAttachmentId: input.TransitGatewayAttachmentId },
          ],
        }),
      ),
    writes: [["CreateTransitGatewayRoute"], ["DeleteTransitGatewayRoute"]],
  },
  {
    name: "EC2Ipam",
    declare: () => {
      const config = {
        Tier: "free" as const,
        OperatingRegions: [{ RegionName: "eu-west-1" }],
      };
      new EC2Ipam("subject", { config });
    },
    serve: () =>
      serve(
        { create: "CreateIpam", read: "DescribeIpams", delete: "DeleteIpam" },
        "Ipams",
        (input) => ({
          ...input,
          IpamId: "ipam-1",
          IpamRegion: "us-east-1",
          OperatingRegions: [
            { RegionName: "us-east-1" },
            ...input.OperatingRegions,
          ],
          EnablePrivateGua: false,
          State: "create-complete",
        }),
        (Ipam) => ({ Ipam }),
      ),
    writes: [["CreateIpam"], ["DeleteIpam"]],
  },
  {
    name: "EC2IpamPool",
    declare: () => {
      const config = {
        IpamScopeId: "ipam-scope-1",
        AddressFamily: "ipv4" as const,
        AllocationDefaultNetmaskLength: 24,
      };
      new EC2IpamPool("subject", { config });
    },
    serve: () =>
      serve(
        {
          create: "CreateIpamPool",
          read: "DescribeIpamPools",
          delete: "DeleteIpamPool",
        },
        "IpamPools",
        (input) => ({
          ...input,
          IpamPoolId: "ipam-pool-1",
          State: "create-complete",
          AutoImport: false,
        }),
        (IpamPool) => ({ IpamPool }),
      ),
    writes: [["CreateIpamPool"], ["DeleteIpamPool"]],
  },
];

/** The calls that change something, without the search for a route. */
const writes = () =>
  deploys.calls().filter((name) => name !== "SearchTransitGatewayRoutes");

describe.each(cases)("a deploy of $name", ({ declare, serve, writes: all }) => {
  it("makes it once, finds no drift, and deletes it", async () => {
    serve();
    await deploys.deploy(declare);
    expect(writes()).toEqual(all[0]);
    await deploys.deployWithDrift(declare);
    expect(writes()).toEqual(all[0]);
    await deploys.destroy();
    expect(writes()).toEqual(all.flat());
    expect(await deploys.record("subject")).toBeUndefined();
  });
});

const caseOf = (name: string) => cases.find((entry) => entry.name === name)!;

it("keeps the keys of a VPN connection out of the state and the events", async () => {
  const { declare, serve } = caseOf("EC2VpnConnection");
  serve();
  await deploys.deploy(declare);
  await deploys.deployWithDrift(declare);
  const record = JSON.stringify(await deploys.record("subject"));
  expect(record).toContain("vpn-1");
  expect(record).not.toContain(SECRET);
  expect(deploys.reported()).not.toContain(SECRET);
});

it.each([
  "EC2CustomerGateway",
  "EC2VpnConnection",
  "EC2VpcCidrBlockAssociation",
])("never takes over the %s of a create without a reply", async (name) => {
  const { declare, serve, writes: all } = caseOf(name);
  serve();
  const [create] = all[0] as [string];
  const made = answers[create]!;
  let lost = true;
  answers[create] = (input) => {
    // EC2 returns the existing resource for an equal request.
    const answer = found
      ? { [Object.keys(made(input) as object)[0]!]: found }
      : made(input);
    if (lost) {
      lost = false;
      throw lostReply();
    }
    return answer;
  };
  await expect(deploys.deploy(declare)).rejects.toThrow(/socket hang up/);
  await expect(deploys.deploy(declare)).rejects.toThrow(
    /already has .* doesn't take it over/,
  );
  await deploys.destroy().catch(() => {});
  expect(writes()).not.toContain(all[1][0]);
});

it("doesn't make a second IPAM after a lost reply", async () => {
  const { declare, serve } = caseOf("EC2Ipam");
  serve();
  const create = answers.CreateIpam!;
  const tokens: string[] = [];
  answers.CreateIpam = (input) => {
    tokens.push(input.ClientToken);
    const answer = create(input);
    if (tokens.length === 1) throw lostReply();
    return answer;
  };
  await deploys.deploy(declare);
  expect(tokens[1]).toBe(tokens[0]);
  expect(new Set(tokens).size).toBe(1);
});

it("repairs a network ACL entry that someone changed", async () => {
  const { declare, serve } = caseOf("EC2NetworkAclEntry");
  serve();
  await deploys.deploy(declare);
  const [acl] = (answers.DescribeNetworkAcls!({}) as any).NetworkAcls;
  acl.Entries[0].RuleAction = "deny";
  answers.ReplaceNetworkAclEntry = (input) => {
    acl.Entries[0] = input;
  };
  await deploys.deployWithDrift(declare);
  expect(writes()).toEqual(["CreateNetworkAclEntry", "ReplaceNetworkAclEntry"]);
});

it("doesn't replace a network interface for another subnet", async () => {
  const { declare, serve, writes: all } = caseOf("EC2NetworkInterface");
  serve();
  await deploys.deploy(declare);
  const moved = () => {
    const config = { SubnetId: "subnet-2" };
    new EC2NetworkInterface("subject", { config });
  };
  await expect(deploys.deploy(moved)).rejects.toThrow(/untested/);
  expect(writes()).toEqual(all[0]);
});

it("keeps an attached volume in the state when EC2 refuses to detach it", async () => {
  const { declare, serve } = caseOf("EC2VolumeAttachment");
  serve();
  await deploys.deploy(declare);
  answers.DetachVolume = () => {
    throw refusal("OperationNotPermitted", 400, "it is the root volume");
  };
  await expect(deploys.destroy()).rejects.toThrow(/root volume/);
  expect(await deploys.record("subject")).toBeDefined();
});
