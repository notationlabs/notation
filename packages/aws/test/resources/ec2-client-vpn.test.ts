import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { BaseResource } from "@notation/resource";
import {
  EC2ClientVpnAuthorizationRule,
  EC2ClientVpnEndpoint,
  EC2ClientVpnRoute,
} from "src/resources/ec2";
import { lostReply, settle } from "../settle";
import { fakeDeploys, refusal } from "./fake-deploy";

const answers: Record<string, (input: any) => any> = {};
let fake: ReturnType<typeof fakeDeploys>;

beforeEach(() => {
  for (const name of Object.keys(answers)) delete answers[name];
  fake = fakeDeploys("ec2", "EC2Client", answers, [
    EC2ClientVpnAuthorizationRule,
    EC2ClientVpnEndpoint,
    EC2ClientVpnRoute,
  ]);
});
afterEach(() => fake.close());

describe("EC2ClientVpnEndpoint", () => {
  type Config = NonNullable<
    ConstructorParameters<typeof EC2ClientVpnEndpoint>[1]
  >["config"];
  const config = {
    ClientCidrBlock: "10.100.0.0/22",
    ServerCertificateArn: "arn:server",
    AuthenticationOptions: [
      {
        Type: "certificate-authentication",
        MutualAuthentication: { ClientRootCertificateChainArn: "arn:client" },
      },
    ],
    ConnectionLogOptions: { Enabled: false },
  } satisfies Config;
  const declare = (changes: Partial<Config> = {}) =>
    new EC2ClientVpnEndpoint("vpn", { config: { ...config, ...changes } });
  const deploy = (changes?: Partial<Config>) =>
    fake.deploy(() => void declare(changes));
  const drift = (changes?: Partial<Config>) =>
    fake.deployWithDrift(() => void declare(changes));
  let endpoint: Record<string, any> | undefined;

  beforeEach(() => {
    endpoint = undefined;
    answers.CreateClientVpnEndpoint = ({
      TagSpecifications,
      ClientToken: _token,
      ...settings
    }) => {
      endpoint = {
        ...settings,
        // EC2 fills these in.
        VpnPort: settings.VpnPort ?? 443,
        SplitTunnel: settings.SplitTunnel ?? false,
        SecurityGroupIds: settings.SecurityGroupIds ?? ["sg-default"],
        ClientVpnEndpointId: "cvpn-endpoint-1",
        DnsName: "*.cvpn-endpoint-1.example.com",
        Status: { Code: "pending-associate" },
        Tags: TagSpecifications?.[0].Tags ?? [],
      };
      return { ClientVpnEndpointId: "cvpn-endpoint-1" };
    };
    answers.DescribeClientVpnEndpoints = () => {
      if (!endpoint) throw refusal("InvalidClientVpnEndpointId.NotFound");
      return { ClientVpnEndpoints: [endpoint] };
    };
    answers.ModifyClientVpnEndpoint = ({ DnsServers, ...settings }) => {
      Object.assign(endpoint!, settings);
      if (DnsServers) endpoint!.DnsServers = DnsServers.CustomDnsServers ?? [];
      return { Return: true };
    };
    answers.DeleteClientVpnEndpoint = () => {
      endpoint = { ...endpoint, Status: { Code: "deleted" } };
    };
  });

  it("creates an endpoint, then finds nothing to change", async () => {
    await deploy({ DnsServers: ["10.0.0.2"], Tags: { team: "net" } });
    expect(fake.writes).toEqual([
      [
        "CreateClientVpnEndpoint",
        {
          ...config,
          DnsServers: ["10.0.0.2"],
          ClientToken: expect.any(String),
          TagSpecifications: [
            {
              ResourceType: "client-vpn-endpoint",
              Tags: [{ Key: "team", Value: "net" }],
            },
          ],
        },
      ],
    ]);
    await drift({ DnsServers: ["10.0.0.2"], Tags: { team: "net" } });
    expect(fake.calls()).toHaveLength(1);
    await fake.destroy();
    expect(endpoint!.Status.Code).toBe("deleted");
  });

  it("sends only what changed, with the DNS servers in the update's form", async () => {
    await deploy();
    await deploy({ DnsServers: ["10.0.0.2", "10.0.0.3"] });
    expect(fake.writes.at(-1)).toEqual([
      "ModifyClientVpnEndpoint",
      {
        ClientVpnEndpointId: "cvpn-endpoint-1",
        DnsServers: {
          Enabled: true,
          CustomDnsServers: ["10.0.0.2", "10.0.0.3"],
        },
      },
    ]);
    await deploy();
    expect(fake.writes.at(-1)![1].DnsServers).toEqual({ Enabled: false });
  });

  it("resets settings to the defaults of AWS when config drops them", async () => {
    await deploy({
      SplitTunnel: true,
      SelfServicePortal: "disabled",
      SessionTimeoutHours: 8,
      ClientLoginBannerOptions: { Enabled: true, BannerText: "Hello" },
    });
    await deploy();
    expect(fake.writes.at(-1)).toEqual([
      "ModifyClientVpnEndpoint",
      {
        ClientVpnEndpointId: "cvpn-endpoint-1",
        SplitTunnel: false,
        SelfServicePortal: "enabled",
        SessionTimeoutHours: 24,
        ClientLoginBannerOptions: { Enabled: false },
      },
    ]);
  });

  it("undoes changes that weaken access outside deploy", async () => {
    const wanted: Partial<Config> = {
      ClientConnectOptions: { Enabled: true, LambdaFunctionArn: "arn:check" },
      ConnectionLogOptions: { Enabled: true, CloudwatchLogGroup: "vpn" },
      DevicePostureOptions: {
        Enabled: true,
        TrustProviders: [{ TrustProviderType: "jamf", TenantId: "t" }],
      },
    };
    await deploy(wanted);
    // EC2 chooses a stream itself, which is no change.
    endpoint!.ConnectionLogOptions.CloudwatchLogStream = "chosen";
    await drift(wanted);
    expect(fake.calls()).toHaveLength(1);
    endpoint!.ClientConnectOptions = { Enabled: false };
    endpoint!.DevicePostureOptions = {};
    await drift(wanted);
    expect(fake.writes.at(-1)).toEqual([
      "ModifyClientVpnEndpoint",
      {
        ClientVpnEndpointId: "cvpn-endpoint-1",
        ClientConnectOptions: wanted.ClientConnectOptions,
        DevicePostureOptions: wanted.DevicePostureOptions,
      },
    ]);
  });

  it("sends the VPC with the security groups, in any order", async () => {
    const groups = { VpcId: "vpc-1", SecurityGroupIds: ["sg-1", "sg-2"] };
    await deploy(groups);
    endpoint!.SecurityGroupIds = ["sg-2", "sg-1"];
    await drift(groups);
    expect(fake.calls()).toHaveLength(1);
    await deploy({ VpcId: "vpc-1", SecurityGroupIds: ["sg-3"] });
    expect(fake.writes.at(-1)![1]).toEqual({
      ClientVpnEndpointId: "cvpn-endpoint-1",
      VpcId: "vpc-1",
      SecurityGroupIds: ["sg-3"],
    });
  });

  it("doesn't disconnect the clients again in another attempt", async () => {
    await deploy();
    endpoint!.DnsServers = ["10.0.0.2"];
    const resource: BaseResource = declare();
    const DnsServers = ["10.0.0.2"];
    await resource.update!(
      { ClientVpnEndpointId: "cvpn-endpoint-1" },
      { DnsServers },
      { ...config, DnsServers },
      {},
    );
    expect(fake.calls()).toHaveLength(1);
  });

  it("sends the same token again after a lost reply", async () => {
    const createOne = answers.CreateClientVpnEndpoint!;
    let attempts = 0;
    answers.CreateClientVpnEndpoint = (input) => {
      const created = createOne(input);
      if (++attempts === 1) throw lostReply();
      return created;
    };
    const resource: BaseResource = declare();
    await settle((context) => resource.create(config, context) as Promise<any>);
    const tokens = fake.writes.map(([, { ClientToken }]) => ClientToken);
    expect(tokens).toHaveLength(2);
    expect(tokens[0]).toBe(tokens[1]);
  });

  it("connects to a transit gateway instead of a VPC", async () => {
    const TransitGatewayConfiguration = { TransitGatewayId: "tgw-1" };
    await deploy({ TransitGatewayConfiguration });
    expect(fake.writes[0]![1]).toMatchObject({ TransitGatewayConfiguration });
    await expect(
      fake.deploy(
        () =>
          void new EC2ClientVpnEndpoint("both", {
            config: { ...config, TransitGatewayConfiguration, VpcId: "vpc-1" },
          }),
      ),
    ).rejects.toThrow("can't have VpcId or SecurityGroupIds");
  });

  it.each<[string, Partial<Config>, Partial<Config>, string]>([
    ["the description", { Description: "a" }, {}, "remove Description"],
    ["the VPC", { VpcId: "vpc-1" }, {}, "remove VpcId"],
    [
      "the VPC without new groups",
      { VpcId: "vpc-1" },
      { VpcId: "vpc-2" },
      "Set SecurityGroupIds to groups of the new VPC",
    ],
    ["the addresses", {}, { ClientCidrBlock: "10.200.0.0/22" }, "untested"],
  ])("refuses to change %s", async (_, before, after, message) => {
    await deploy(before);
    await expect(deploy(after)).rejects.toThrow(message);
    expect(fake.calls()).toHaveLength(1);
  });

  it("can turn off a log with a stream", async () => {
    await deploy({
      ConnectionLogOptions: {
        Enabled: true,
        CloudwatchLogGroup: "vpn",
        CloudwatchLogStream: "all",
      },
    });
    await deploy();
    expect(fake.writes.at(-1)![1].ConnectionLogOptions).toEqual({
      Enabled: false,
    });
  });

  it("keeps the log settings that config doesn't have", async () => {
    const log = (CloudwatchLogGroup: string) => ({
      ConnectionLogOptions: { Enabled: true as const, CloudwatchLogGroup },
    });
    const IncludeAuthorizationPolicyContext = true;
    await deploy(log("vpn"));
    Object.assign(endpoint!.ConnectionLogOptions, {
      IncludeAuthorizationPolicyContext,
      CloudwatchLogStream: "theirs",
    });
    // The other group can lack the stream.
    await deploy(log("other"));
    expect(endpoint!.ConnectionLogOptions).toEqual({
      Enabled: true,
      CloudwatchLogGroup: "other",
      IncludeAuthorizationPolicyContext,
    });
    endpoint!.ConnectionLogOptions.CloudwatchLogStream = "theirs";
    await deploy({
      ConnectionLogOptions: {
        ...log("other").ConnectionLogOptions,
        IncludeAuthorizationPolicyContext: false,
      },
    });
    expect(endpoint!.ConnectionLogOptions).toEqual({
      Enabled: true,
      CloudwatchLogGroup: "other",
      CloudwatchLogStream: "theirs",
      IncludeAuthorizationPolicyContext: false,
    });
  });

  it.each([
    [{ ClientCidrBlock: "10.0.0.0/23" }, "from a /12 to a /22"],
    [{ ClientCidrBlock: "10.0.0.0/11" }, "from a /12 to a /22"],
    [{ SecurityGroupIds: ["sg-1"] }, "Set VpcId"],
  ])("refuses %o", async (changes, message) => {
    await expect(deploy(changes)).rejects.toThrow(message);
    expect(fake.writes).toEqual([]);
  });
});

describe("EC2ClientVpnRoute", () => {
  const config = {
    ClientVpnEndpointId: "cvpn-endpoint-1",
    DestinationCidrBlock: "0.0.0.0/0",
    TargetVpcSubnetId: "subnet-1",
  };
  const declare = (
    given: typeof config | Omit<typeof config, "TargetVpcSubnetId"> = config,
  ) => new EC2ClientVpnRoute("internet", { config: given });
  let routes: Record<string, any>[];

  beforeEach(() => {
    routes = [
      {
        DestinationCidr: "0.0.0.0/0",
        TargetSubnet: "subnet-2",
        Status: { Code: "active" },
      },
    ];
    answers.DescribeClientVpnRoutes = ({ NextToken }) =>
      NextToken
        ? { Routes: routes.slice(1) }
        : { Routes: routes.slice(0, 1), NextToken: "more" };
    answers.CreateClientVpnRoute = (input) => {
      const { DestinationCidrBlock, TargetVpcSubnetId = "" } = input;
      const same = (route: any) =>
        route.DestinationCidr === DestinationCidrBlock &&
        route.TargetSubnet === TargetVpcSubnetId;
      if (routes.some(same)) throw refusal("InvalidClientVpnDuplicateRoute");
      routes.push({
        DestinationCidr: DestinationCidrBlock,
        TargetSubnet: TargetVpcSubnetId,
        Status: { Code: "active" },
      });
    };
    answers.DeleteClientVpnRoute = ({ TargetVpcSubnetId = "" }) => {
      routes = routes.filter(
        (route) => route.TargetSubnet !== TargetVpcSubnetId,
      );
    };
  });

  it.each([
    ["a subnet", config],
    [
      "a transit gateway",
      {
        ClientVpnEndpointId: "cvpn-endpoint-1",
        DestinationCidrBlock: "0.0.0.0/0",
      },
    ],
  ])("adds and deletes only its own route to %s", async (_, given) => {
    await fake.deploy(() => void declare(given));
    await fake.deployWithDrift(() => void declare(given));
    expect(fake.writes).toEqual([
      ["CreateClientVpnRoute", { ...given, ClientToken: expect.any(String) }],
    ]);
    await fake.destroy();
    expect(routes.map(({ TargetSubnet }) => TargetSubnet)).toEqual([
      "subnet-2",
    ]);
  });

  it("never takes over a route that exists", async () => {
    routes[0]!.TargetSubnet = "subnet-1";
    await expect(fake.deploy(() => void declare())).rejects.toThrow();
    expect(fake.reported()).toContain("can't confirm that this deployment");
    await fake.destroy();
    expect(routes).toHaveLength(1);
  });

  it("says what to do before a subnet is associated", async () => {
    answers.CreateClientVpnRoute = () => {
      throw refusal("InvalidClientVpnActiveAssociationNotFound");
    };
    await expect(fake.deploy(() => void declare())).rejects.toThrow();
    expect(fake.reported()).toContain("call dependOn with the");
  });

  it("fails for a route that EC2 couldn't add", async () => {
    routes[0] = {
      DestinationCidr: "0.0.0.0/0",
      TargetSubnet: "subnet-1",
      Status: { Code: "failed" },
    };
    const resource: BaseResource = declare();
    await expect(resource.read!(config)).rejects.toThrow("the state failed");
  });

  it("has nothing to delete when the endpoint is gone", async () => {
    answers.DeleteClientVpnRoute = answers.DescribeClientVpnRoutes = () => {
      throw refusal("InvalidClientVpnEndpointId.NotFound");
    };
    const resource: BaseResource = declare();
    await settle((context) => resource.delete(config, config, context));
  });

  it("refuses a target that it couldn't read", async () => {
    await expect(
      fake.deploy(
        () => void declare({ ...config, TargetVpcSubnetId: "local" }),
      ),
    ).rejects.toThrow("Expected the ID of a subnet");
  });
});

describe("EC2ClientVpnAuthorizationRule", () => {
  const network = {
    ClientVpnEndpointId: "cvpn-endpoint-1",
    TargetNetworkCidr: "10.0.0.0/16",
  };
  const group = { ...network, AccessGroupId: "S-1" };
  const everyone = { ...network, AuthorizeAllGroups: true } as const;
  let rules: Record<string, any>[];

  beforeEach(() => {
    rules = [];
    answers.DescribeClientVpnAuthorizationRules = () => ({
      AuthorizationRules: rules,
    });
    answers.AuthorizeClientVpnIngress = (input) => {
      const AccessAll = input.AuthorizeAllGroups ?? false;
      const GroupId = input.AccessGroupId ?? "";
      if (
        rules.some(
          (rule) => rule.AccessAll === AccessAll && rule.GroupId === GroupId,
        )
      ) {
        throw refusal("InvalidClientVpnDuplicateAuthorizationRule");
      }
      rules.push({
        DestinationCidr: input.TargetNetworkCidr,
        AccessAll,
        GroupId,
        Status: { Code: "active" },
      });
    };
    answers.RevokeClientVpnIngress = (input) => {
      rules = rules.filter((rule) =>
        input.RevokeAllGroups
          ? !rule.AccessAll
          : rule.GroupId !== input.AccessGroupId,
      );
    };
  });

  const declareBoth = () => {
    new EC2ClientVpnAuthorizationRule("group", { config: group });
    new EC2ClientVpnAuthorizationRule("everyone", { config: everyone });
  };

  it("tells a rule for a group from one for everyone", async () => {
    await fake.deploy(declareBoth);
    await fake.deployWithDrift(declareBoth);
    expect(fake.calls()).toEqual([
      "AuthorizeClientVpnIngress",
      "AuthorizeClientVpnIngress",
    ]);
    const resource: BaseResource = new EC2ClientVpnAuthorizationRule("one", {
      config: everyone,
    });
    await settle((context) => resource.delete(everyone, everyone, context));
    expect(fake.writes.at(-1)).toEqual([
      "RevokeClientVpnIngress",
      { ...network, RevokeAllGroups: true },
    ]);
    expect(rules).toMatchObject([{ GroupId: "S-1" }]);
    await fake.destroy();
    expect(rules).toEqual([]);
  });

  it("never takes over a rule that exists", async () => {
    answers.AuthorizeClientVpnIngress!(group);
    await expect(fake.deploy(declareBoth)).rejects.toThrow();
    expect(fake.reported()).toContain("can't confirm that this deployment");
  });

  it.each([network, { ...group, AuthorizeAllGroups: true } as const])(
    "refuses %o",
    async (config) => {
      await expect(
        fake.deploy(
          () => void new EC2ClientVpnAuthorizationRule("bad", { config }),
        ),
      ).rejects.toThrow("Set either AccessGroupId, or AuthorizeAllGroups");
    },
  );

  it("refuses a range that EC2 would store in another form", async () => {
    const config = { ...group, TargetNetworkCidr: "10.0.0.7/16" };
    await expect(
      fake.deploy(
        () => void new EC2ClientVpnAuthorizationRule("bad", { config }),
      ),
    ).rejects.toThrow("10.0.0.7/16");
  });
});
