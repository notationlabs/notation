import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  ResourceCreationUnknownError,
  ResourceNotFoundError,
  ResourceOperationPendingError,
  type BaseResource,
} from "@notation/resource";
import { AwsNetworkError } from "@notation/blueprints-aws-ec2";
import {
  EC2CustomerGateway,
  EC2Ipam,
  EC2IpamPool,
  EC2TransitGatewayRoute,
  EC2TransitGatewayVpcAttachment,
  EC2VpnConnection,
} from "src/resources/ec2";
import { awsFailure, fails, mockClient } from "../mock-client";

const ec2 = vi.hoisted(() => ({ current: undefined as any }));
vi.mock("src/resources/ec2/client", () => ({
  ec2Client: () => ec2.current.client,
}));

const mock = mockClient();
ec2.current = mock;
const { answers, names, inputs } = mock;

const lostReply = () =>
  new AwsNetworkError({ service: "ec2", call: "Test", message: "reset" });
const noState = {} as any;

/** Runs an operation once, and returns its pending error. */
async function pending(run: Promise<unknown>): Promise<any> {
  const error = await run.then(
    () => new Error("The operation ended"),
    (caught) => caught,
  );
  if (!ResourceOperationPendingError.is(error)) throw error;
  return error;
}

/** Runs an operation as deploy does, until it ends. */
async function settle<T>(run: (context?: any) => Promise<T>): Promise<T> {
  let context: any;
  for (let i = 0; i < 20; i++) {
    try {
      return await run(context);
    } catch (error) {
      if (!ResourceOperationPendingError.is(error)) throw error;
      context = error.callbackContext;
    }
  }
  throw new Error("still pending");
}

const derive = async (subject: BaseResource, config: object) =>
  subject.deriveParams!({ id: "subject", config, deps: {} } as any);

beforeEach(() => mock.reset());

describe("EC2CustomerGateway", () => {
  const config = {
    Type: "ipsec.1" as const,
    IpAddress: "192.0.2.1",
    BgpAsn: 65_000,
  };
  const subject: BaseResource = new EC2CustomerGateway("office", { config });
  const key = { CustomerGatewayId: "cgw-1" };
  let gateways: any[];

  beforeEach(() => {
    gateways = [];
    answers.describeCustomerGateways = () => ({ CustomerGateways: gateways });
    answers.createCustomerGateway = () => ({ CustomerGateway: key });
  });

  it("creates a gateway with its tags", async () => {
    expect(await subject.create({ ...config, Tags: { a: "1" } })).toEqual(key);
    expect(inputs("createCustomerGateway")).toEqual([
      {
        ...config,
        TagSpecifications: [
          {
            ResourceType: "customer-gateway",
            Tags: [{ Key: "a", Value: "1" }],
          },
        ],
      },
    ]);
  });

  it("refuses a gateway that EC2 already had", async () => {
    gateways = [{ ...key, State: "available" }];
    await expect(subject.create(config)).rejects.toThrow(
      /already has a customer gateway with these settings, cgw-1/,
    );
  });

  it("refuses the second of two equal gateways in a deploy", async () => {
    // EC2 returns the first gateway to both creates.
    answers.createCustomerGateway = async () => {
      await new Promise((resolve) => setTimeout(resolve, 5));
      gateways = [{ ...key, State: "available" }];
      return { CustomerGateway: key };
    };
    const results = await Promise.allSettled([
      subject.create(config),
      subject.create(config),
    ]);
    expect(results.map(({ status }) => status)).toEqual([
      "fulfilled",
      "rejected",
    ]);
  });

  it("doesn't know what a lost reply made", async () => {
    answers.createCustomerGateway = fails(lostReply());
    await expect(subject.create(config)).rejects.toThrow(
      ResourceCreationUnknownError,
    );
  });

  it("changes only the tags", async () => {
    gateways = [{ ...key, State: "available", Tags: [] }];
    await subject.update!(key, {}, config, noState);
    expect(names()).toEqual([]);
    const Tags = { a: "1" };
    await subject.update!(key, { Tags }, { ...config, Tags }, noState);
    expect(names().at(-1)).toBe("createTags");
  });

  it("is missing when EC2 still lists the deleted gateway", async () => {
    gateways = [{ ...key, State: "deleted" }];
    await expect(subject.read!(key, undefined, config)).rejects.toThrow(
      ResourceNotFoundError,
    );
    await subject.delete(key, noState);
  });

  it.each([
    [{ Type: "ipsec.1" }, /Set IpAddress, CertificateArn or both/],
    [{ ...config, BgpAsnExtended: 4_200_000_000 }, /either BgpAsn/],
  ])("refuses %j", async (params, message) => {
    await expect(derive(subject, params)).rejects.toThrow(message);
  });
});

describe("EC2VpnConnection", () => {
  const SECRET = "pre-shared-key-of-the-tunnel";
  const config = {
    Type: "ipsec.1" as const,
    CustomerGatewayId: "cgw-1",
    TransitGatewayId: "tgw-1",
  };
  const subject: BaseResource = new EC2VpnConnection("vpn", { config });
  const key = { VpnConnectionId: "vpn-1" };
  let live: any;
  let connections: any[];

  beforeEach(() => {
    live = {
      ...key,
      ...config,
      State: "available",
      CustomerGatewayConfiguration: `<pre_shared_key>${SECRET}</pre_shared_key>`,
      Options: {
        LocalIpv4NetworkCidr: "0.0.0.0/0",
        RemoteIpv4NetworkCidr: "0.0.0.0/0",
        TunnelBandwidth: "standard",
        TunnelOptions: [
          { OutsideIpAddress: "192.0.2.10", PreSharedKey: SECRET },
          { OutsideIpAddress: "192.0.2.11", PreSharedKey: SECRET },
        ],
      },
      Tags: [],
    };
    connections = [];
    answers.describeVpnConnections = ({ VpnConnectionIds }) => ({
      VpnConnections: VpnConnectionIds ? [live] : connections,
    });
    answers.createVpnConnection = () => ({ VpnConnection: live });
    answers.modifyVpnConnection = ({ VpnConnectionId, ...change }) => {
      if (change.VpnGatewayId) live.TransitGatewayId = undefined;
      if (change.TransitGatewayId) live.VpnGatewayId = undefined;
      Object.assign(live, change);
    };
    answers.modifyVpnConnectionOptions = ({ VpnConnectionId, ...change }) => {
      Object.assign(live.Options, change);
    };
  });

  const update = (params: any, patch: any = params) =>
    settle((context) =>
      subject.update!(key, patch, { ...config, ...params }, noState, context),
    );

  it("creates a connection, and returns only its ID", async () => {
    const created = await subject.create({
      ...config,
      VpnGatewayId: null,
      StaticRoutesOnly: true,
      TunnelOptions: [{ StartupAction: "start" }],
    });
    expect(created).toEqual(key);
    expect(inputs("createVpnConnection")).toEqual([
      {
        ...config,
        Options: {
          StaticRoutesOnly: true,
          TunnelOptions: [{ StartupAction: "start" }],
        },
      },
    ]);
  });

  it("refuses a connection that EC2 already had, without its keys", async () => {
    connections = [live];
    const error = await subject.create(config).catch((caught) => caught);
    expect(error.message).toMatch(/already has a VPN connection.*vpn-1/);
    expect(error.message).not.toContain(SECRET);
  });

  it("never reads a pre-shared key", async () => {
    const read = await subject.read!(key, undefined, config);
    expect(read).toMatchObject({
      CustomerGatewayId: "cgw-1",
      TransitGatewayId: "tgw-1",
      VpnGatewayId: null,
      TunnelAddresses: ["192.0.2.10", "192.0.2.11"],
    });
    expect(JSON.stringify(read)).not.toContain(SECRET);
  });

  it("doesn't take a pre-shared key, and doesn't show it", () => {
    const TunnelOptions = [{ PreSharedKey: SECRET }] as any;
    let error: any;
    try {
      new EC2VpnConnection("keys", { config: { ...config, TunnelOptions } });
    } catch (caught) {
      error = caught;
    }
    expect(error.message).toMatch(/PreSharedKey/);
    expect(error.message).not.toContain(SECRET);
  });

  it.each(["pending", "modifying", "deleting"])(
    "waits while %s",
    async (State) => {
      live.State = State;
      const error = await pending(subject.read!(key, undefined, config));
      expect(
        JSON.stringify([error.message, error.callbackContext]),
      ).not.toContain(SECRET);
    },
  );

  it("makes one change after the other, and waits for each", async () => {
    await update({
      TransitGatewayId: null,
      VpnGatewayId: "vgw-1",
      CustomerGatewayId: "cgw-2",
      LocalIpv4NetworkCidr: "10.0.0.0/8",
      RemoteIpv4NetworkCidr: "0.0.0.0/0",
    });
    expect(mock.calls.filter(([name]) => name.startsWith("modify"))).toEqual([
      ["modifyVpnConnection", { ...key, VpnGatewayId: "vgw-1" }],
      ["modifyVpnConnection", { ...key, CustomerGatewayId: "cgw-2" }],
      [
        "modifyVpnConnectionOptions",
        { ...key, LocalIpv4NetworkCidr: "10.0.0.0/8" },
      ],
    ]);
  });

  it("changes nothing else for new tags", async () => {
    await update({ Tags: { a: "1" } });
    expect(names()).toEqual(["describeVpnConnections", "createTags"]);
  });

  it("refuses to remove what EC2 can't reset", async () => {
    const reject = (previous: object, desired: object) =>
      subject.rejectChange!(previous, desired, { replace: false });
    expect(reject(config, { ...config, TransitGatewayId: null })).toMatch(
      /no call that removes the gateway/,
    );
    const moved = { ...config, TransitGatewayId: null, VpnGatewayId: "vgw-1" };
    expect(reject(config, moved)).toBeUndefined();
    expect(reject({ ...config, TunnelBandwidth: "large" }, config)).toMatch(
      /TunnelBandwidth/,
    );
    await expect(
      derive(subject, { ...config, VpnGatewayId: "vgw-1" }),
    ).rejects.toThrow(/either VpnGatewayId or TransitGatewayId/);
  });

  it("refuses to replace the connection for another tunnel", () => {
    const changed = { ...config, TunnelOptions: [{ StartupAction: "start" }] };
    expect(subject.rejectChange!(config, changed, { replace: true })).toMatch(
      /replace an untested resource/,
    );
  });

  it("waits until the connection is gone", async () => {
    answers.deleteVpnConnection = () => {
      live.State = "deleting";
    };
    const first = await pending(subject.delete(key, noState));
    live.State = "deleted";
    await subject.delete(key, noState, first.callbackContext);
    expect(inputs("deleteVpnConnection")).toEqual([key]);
  });
});

describe("EC2TransitGatewayVpcAttachment", () => {
  const config = {
    TransitGatewayId: "tgw-1",
    VpcId: "vpc-1",
    SubnetIds: ["subnet-1"],
  };
  const subject: BaseResource = new EC2TransitGatewayVpcAttachment("a", {
    config,
  });
  const key = { TransitGatewayAttachmentId: "tgw-attach-1" };
  let live: any;
  let listed: any[];

  beforeEach(() => {
    live = {
      ...key,
      ...config,
      State: "available",
      Options: { DnsSupport: "enable", Ipv6Support: "disable" },
    };
    listed = [];
    answers.describeTransitGatewayVpcAttachments = ({
      TransitGatewayAttachmentIds,
    }) => ({
      TransitGatewayVpcAttachments: TransitGatewayAttachmentIds
        ? [live]
        : listed,
    });
    answers.createTransitGatewayVpcAttachment = () => ({
      TransitGatewayVpcAttachment: key,
    });
    answers.modifyTransitGatewayVpcAttachment = (input) => {
      live.SubnetIds = [
        ...live.SubnetIds.filter(
          (id: string) => !input.RemoveSubnetIds?.includes(id),
        ),
        ...(input.AddSubnetIds ?? []),
      ];
      live.Options = input.Options ?? live.Options;
    };
  });

  const update = (params: any) =>
    settle((context) =>
      subject.update!(key, params, { ...config, ...params }, noState, context),
    );

  it("attaches the VPC once", async () => {
    // Another VPC, and an attachment that is gone.
    listed = [
      { ...live, VpcId: "vpc-2" },
      { ...live, State: "deleted" },
    ];
    expect(await subject.create(config)).toEqual(key);
    listed = [live];
    await expect(subject.create(config)).rejects.toThrow(
      /vpc-1 already has the attachment tgw-attach-1 to tgw-1/,
    );
    expect(inputs("createTransitGatewayVpcAttachment")).toEqual([config]);
  });

  it("finds an existing attachment on a later page", async () => {
    answers.describeTransitGatewayVpcAttachments = ({ NextToken }) =>
      NextToken
        ? { TransitGatewayVpcAttachments: [live] }
        : { TransitGatewayVpcAttachments: [], NextToken: "2" };
    await expect(subject.create(config)).rejects.toThrow(/already has/);
  });

  it("doesn't wait for the owner of the transit gateway", async () => {
    live.State = "pending";
    await pending(subject.read!(key, undefined, config));
    live.State = "pendingAcceptance";
    expect(await subject.read!(key, undefined, config)).toMatchObject({
      SubnetIds: ["subnet-1"],
      State: "pendingAcceptance",
    });
    live.State = "rejected";
    await expect(subject.read!(key, undefined, config)).rejects.toThrow(
      /rejected/,
    );
  });

  it("sends the other options back", async () => {
    await update({
      SubnetIds: ["subnet-2"],
      Options: { ApplianceModeSupport: "enable" },
    });
    expect(inputs("modifyTransitGatewayVpcAttachment")).toEqual([
      {
        ...key,
        AddSubnetIds: ["subnet-2"],
        RemoveSubnetIds: ["subnet-1"],
        Options: {
          DnsSupport: "enable",
          Ipv6Support: "disable",
          ApplianceModeSupport: "enable",
        },
      },
    ]);
  });

  it("leaves the options alone when only the subnets change", async () => {
    await update({ SubnetIds: ["subnet-1", "subnet-2"] });
    expect(inputs("modifyTransitGatewayVpcAttachment")).toEqual([
      { ...key, AddSubnetIds: ["subnet-2"] },
    ]);
  });

  it("refuses to remove an option", () => {
    expect(
      subject.rejectChange!(
        { ...config, Options: { ApplianceModeSupport: "enable" } },
        { ...config, Options: {} },
        { replace: false },
      ),
    ).toMatch(/Options.ApplianceModeSupport/);
  });

  it("waits until the attachment is gone", async () => {
    answers.deleteTransitGatewayVpcAttachment = () => {
      live.State = "deleting";
    };
    const first = await pending(subject.delete(key, noState));
    live.State = "deleted";
    await subject.delete(key, noState, first.callbackContext);
    expect(inputs("deleteTransitGatewayVpcAttachment")).toEqual([key]);
  });
});

describe("EC2TransitGatewayRoute", () => {
  const key = {
    TransitGatewayRouteTableId: "tgw-rtb-1",
    DestinationCidrBlock: "10.1.0.0/16",
  };
  const target = { TransitGatewayAttachmentId: "tgw-attach-1" };
  const config = { ...key, ...target };
  const subject: BaseResource = new EC2TransitGatewayRoute("route", { config });
  let routes: any[];
  const route = (id: string | undefined, more: object = {}) => ({
    DestinationCidrBlock: key.DestinationCidrBlock,
    Type: "static",
    State: id ? "active" : "blackhole",
    ...(id && {
      TransitGatewayAttachments: [{ TransitGatewayAttachmentId: id }],
    }),
    ...more,
  });

  beforeEach(() => {
    routes = [];
    answers.searchTransitGatewayRoutes = () => ({ Routes: routes });
    answers.replaceTransitGatewayRoute = (input) => {
      routes = [route(input.TransitGatewayAttachmentId)];
    };
    answers.deleteTransitGatewayRoute = () => {
      routes = [];
    };
  });

  it("creates a route next to a propagated one", async () => {
    routes = [route("tgw-attach-9", { Type: "propagated" })];
    await subject.create({ ...config, Blackhole: false });
    expect(inputs("createTransitGatewayRoute")).toEqual([config]);
    await subject.create({
      ...key,
      TransitGatewayAttachmentId: null,
      Blackhole: true,
    });
    expect(inputs("createTransitGatewayRoute")[1]).toEqual({
      ...key,
      Blackhole: true,
    });
  });

  it("doesn't take over a static route", async () => {
    routes = [route("tgw-attach-1")];
    await expect(subject.create(config)).rejects.toThrow(
      /already has a static route to 10.1.0.0\/16/,
    );
    expect(names()).toEqual(["searchTransitGatewayRoutes"]);
  });

  it("looks for exactly its own range", async () => {
    routes = [route(undefined, { DestinationCidrBlock: "10.1.2.0/24" })];
    await expect(subject.read!(key, undefined, config)).rejects.toThrow(
      ResourceNotFoundError,
    );
    expect(inputs("searchTransitGatewayRoutes")).toEqual([
      {
        TransitGatewayRouteTableId: "tgw-rtb-1",
        Filters: [
          { Name: "route-search.exact-match", Values: ["10.1.0.0/16"] },
        ],
      },
    ]);
  });

  it("keeps the target of a route whose attachment is gone", async () => {
    routes = [route("tgw-attach-1", { State: "blackhole" })];
    expect(await subject.read!(key, undefined, config)).toEqual({
      ...config,
      Blackhole: false,
    });
    routes = [route(undefined)];
    expect(await subject.read!(key, undefined, config)).toEqual({
      ...key,
      TransitGatewayAttachmentId: null,
      Blackhole: true,
    });
  });

  it("replaces the target in place", async () => {
    routes = [route("tgw-attach-1")];
    const change = { TransitGatewayAttachmentId: "tgw-attach-2" };
    await settle((context) =>
      subject.update!(key, change, { ...config, ...change }, noState, context),
    );
    expect(inputs("replaceTransitGatewayRoute")).toEqual([
      { ...key, ...change },
    ]);
  });

  it("deletes the static route, and leaves a propagated one", async () => {
    routes = [route("tgw-attach-1")];
    answers.deleteTransitGatewayRoute = () => {
      routes = [route("tgw-attach-9", { Type: "propagated" })];
    };
    await subject.delete(key, noState);
    expect(inputs("deleteTransitGatewayRoute")).toEqual([key]);
  });

  it("needs exactly one target", async () => {
    await expect(derive(subject, key)).rejects.toThrow(/Set either/);
    await expect(
      derive(subject, { ...config, Blackhole: true }),
    ).rejects.toThrow(/Set either/);
  });
});

describe("EC2Ipam", () => {
  const config = { Tier: "free" as const };
  const subject: BaseResource = new EC2Ipam("ipam", { config });
  const key = { IpamId: "ipam-1" };
  const regions = (...list: string[]) =>
    list.map((RegionName) => ({ RegionName }));
  let live: any;

  beforeEach(() => {
    live = {
      ...key,
      ...config,
      IpamRegion: "eu-west-2",
      OperatingRegions: regions("eu-west-2", "us-east-1"),
      State: "create-complete",
      PrivateDefaultScopeId: "ipam-scope-1",
    };
    answers.createIpam = () => ({ Ipam: key });
    answers.describeIpams = () => ({ Ipams: [live] });
  });

  it("makes one IPAM after a lost reply", async () => {
    let attempts = 0;
    answers.createIpam = () => {
      if (attempts++ === 0) throw lostReply();
      return { Ipam: key };
    };
    const params = { ...config, OperatingRegions: regions("us-east-1") };
    expect(await settle((at) => subject.create(params, at))).toEqual(key);
    const [first, second] = inputs("createIpam");
    expect(second).toEqual(first);
    expect(first).toMatchObject(params);
  });

  it("ignores its own region unless the config has it", async () => {
    const read = async (...names: string[]) => {
      const params = { ...config, OperatingRegions: regions(...names) };
      return ((await subject.read!(key, undefined, params)) as any)
        .OperatingRegions;
    };
    expect(await read("us-east-1")).toEqual(regions("us-east-1"));
    expect(await read("us-east-1", "eu-west-2")).toEqual(
      regions("us-east-1", "eu-west-2"),
    );
  });

  it("never removes its own region", async () => {
    answers.modifyIpam = () => {
      live.OperatingRegions = regions("eu-west-2", "eu-west-1");
      live.Tier = "advanced";
    };
    const params = {
      Tier: "advanced",
      OperatingRegions: regions("eu-west-1"),
    };
    await settle((context) =>
      subject.update!(key, params, params, noState, context),
    );
    expect(inputs("modifyIpam")).toEqual([
      {
        ...key,
        Tier: "advanced",
        AddOperatingRegions: regions("eu-west-1"),
        RemoveOperatingRegions: regions("us-east-1"),
      },
    ]);
  });

  it("deletes the IPAM without its pools", async () => {
    answers.deleteIpam = () => {
      live.State = "delete-in-progress";
    };
    const first = await pending(subject.delete(key, noState));
    live.State = "delete-complete";
    await subject.delete(key, noState, first.callbackContext);
    expect(inputs("deleteIpam")).toEqual([key]);
  });

  it("reports the refusal of a delete", async () => {
    answers.deleteIpam = fails(awsFailure("the IPAM has pools"));
    await expect(subject.delete(key, noState)).rejects.toThrow(/has pools/);
  });

  it("refuses to remove a description", () => {
    expect(
      subject.rejectChange!({ ...config, Description: "a" }, config, {
        replace: false,
      }),
    ).toMatch(/how to reset Description/);
  });
});

describe("EC2IpamPool", () => {
  const config = {
    IpamScopeId: "ipam-scope-1",
    AddressFamily: "ipv4" as const,
  };
  const subject: BaseResource = new EC2IpamPool("pool", { config });
  const key = { IpamPoolId: "ipam-pool-1" };
  const tag = (Value: string) => ({ Key: "team", Value });
  let live: any;

  beforeEach(() => {
    live = {
      ...key,
      AddressFamily: "ipv4",
      State: "create-complete",
      AllocationDefaultNetmaskLength: 24,
      AllocationResourceTags: [tag("web")],
    };
    answers.createIpamPool = () => ({ IpamPool: key });
    answers.describeIpamPools = () => ({ IpamPools: [live] });
  });

  it("creates a pool with a token", async () => {
    const params = { ...config, AllocationResourceTags: [] };
    expect(await subject.create(params)).toEqual(key);
    expect(inputs("createIpamPool")).toEqual([
      { ...config, ClientToken: expect.any(String) },
    ]);
  });

  it("reads only what can change", async () => {
    expect(await subject.read!(key, undefined, config)).toEqual({
      ...key,
      AllocationDefaultNetmaskLength: 24,
      AllocationResourceTags: [tag("web")],
      Tags: {},
    });
  });

  it("sends only what changes", async () => {
    answers.modifyIpamPool = () => {
      live.AllocationDefaultNetmaskLength = undefined;
      live.AllocationMaxNetmaskLength = 28;
      live.AllocationResourceTags = [tag("data")];
    };
    const wanted = {
      AllocationMaxNetmaskLength: 28,
      AllocationResourceTags: [tag("data")],
    };
    await settle((context) =>
      subject.update!(
        key,
        { ...wanted, AllocationDefaultNetmaskLength: undefined },
        { ...config, ...wanted },
        noState,
        context,
      ),
    );
    expect(inputs("modifyIpamPool")).toEqual([
      {
        ...key,
        AllocationMaxNetmaskLength: 28,
        ClearAllocationDefaultNetmaskLength: true,
        AddAllocationResourceTags: [tag("data")],
        RemoveAllocationResourceTags: [tag("web")],
      },
    ]);
  });

  it("leaves a default length that someone set outside deploy", async () => {
    const params = { ...config, AllocationResourceTags: [tag("web")] };
    await subject.update!(key, {}, params, noState);
    expect(names()).toEqual(["describeIpamPools"]);
  });

  it("deletes the pool without its ranges", async () => {
    answers.deleteIpamPool = () => {
      live.State = "delete-complete";
    };
    await subject.delete(key, noState);
    expect(inputs("deleteIpamPool")).toEqual([key]);
  });
});
