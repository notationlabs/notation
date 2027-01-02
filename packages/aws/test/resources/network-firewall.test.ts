import { sources } from "@notation/std/resources";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  NetworkFirewallFirewall,
  NetworkFirewallLoggingConfiguration,
  NetworkFirewallResourcePolicy,
  NetworkFirewallRuleGroup,
  type NetworkFirewallFirewallCreateParams,
  type NetworkFirewallLoggingConfigurationSchema,
  type NetworkFirewallRuleGroupCreateParams,
} from "src/resources/network-firewall";
import { awsError, fakeDeploys, sdkClient } from "./fake-aws-deploy";

const prefix = "arn:aws:network-firewall:us-east-1:123456789012";
const FirewallArn = `${prefix}:firewall/shop`;
const policyArn = (name: string) => `${prefix}:firewall-policy/${name}`;

/** The firewall and the rule group in AWS. */
let firewall: Record<string, any> | undefined;
let group: Record<string, any> | undefined;
let logging: { LogDestinationConfigs: any[]; dashboard: boolean };
let policy: string | undefined;
let version: number;
/** Errors of the next calls. */
let failures: Record<string, Error[]>;
/** What the next reads of the firewall show instead of the truth. */
let reads: ((live: any, status: any) => void)[];
/** The same, for the reads after a create. */
let readsAfterCreate: typeof reads;
let fake: ReturnType<typeof fakeDeploys>;

const missing = () => awsError("ResourceNotFoundException");
const failing = (call: string) => {
  const error = failures[call]?.shift();
  if (error) throw error;
};
const exists = <T>(value: T | undefined): T => {
  if (value === undefined) throw missing();
  return value;
};
/** A call that changes the firewall if its token is the newest one. */
const changing =
  (call: string, apply: (input: any, live: any) => void) => (input: any) => {
    failing(call);
    const live = exists(firewall);
    if (input.UpdateToken !== `token-${version}`) {
      throw awsError("InvalidTokenException");
    }
    apply(input, live);
    version++;
  };
const setting = (call: string, name: string) =>
  changing(call, (input, live) => {
    live[name] = input[name];
  });
const guarded = (live: any, protection: string) => {
  if (live[protection]) throw awsError("InvalidOperationException");
};
const tagged = () => exists(firewall ?? group);

beforeEach(() => {
  firewall = undefined;
  group = undefined;
  logging = { LogDestinationConfigs: [], dashboard: false };
  policy = undefined;
  version = 1;
  failures = {};
  reads = [];
  readsAfterCreate = [(_, status) => (status.Status = "PROVISIONING")];
  fake = fakeDeploys(
    sdkClient("network-firewall", "NetworkFirewallClient"),
    [
      NetworkFirewallFirewall,
      NetworkFirewallLoggingConfiguration,
      NetworkFirewallResourcePolicy,
      NetworkFirewallRuleGroup,
    ],
    {
      CreateFirewall(input) {
        firewall = {
          ...input,
          Description: input.Description,
          FirewallArn,
          NumberOfAssociations: 0,
        };
        failing("CreateFirewall");
        reads = readsAfterCreate;
        return { Firewall: firewall };
      },
      DescribeFirewall() {
        const Firewall = structuredClone(exists(firewall));
        const FirewallStatus = {
          Status: "READY",
          ConfigurationSyncStateSummary: "IN_SYNC",
          SyncStates: Object.fromEntries(
            (Firewall.SubnetMappings ?? []).map(({ SubnetId }: any) => [
              `zone-of-${SubnetId}`,
              { Attachment: { SubnetId, EndpointId: `vpce-${SubnetId}` } },
            ]),
          ),
        };
        reads.shift()?.(Firewall, FirewallStatus);
        return { UpdateToken: `token-${version}`, Firewall, FirewallStatus };
      },
      DeleteFirewall() {
        failing("DeleteFirewall");
        guarded(exists(firewall), "DeleteProtection");
        reads = [
          (_, status) => {
            status.Status = "DELETING";
            firewall = undefined;
          },
        ];
      },
      AssociateFirewallPolicy: changing(
        "AssociateFirewallPolicy",
        (i, live) => {
          guarded(live, "FirewallPolicyChangeProtection");
          live.FirewallPolicyArn = i.FirewallPolicyArn;
        },
      ),
      AssociateSubnets: changing("AssociateSubnets", (input, live) => {
        guarded(live, "SubnetChangeProtection");
        live.SubnetMappings.push(...input.SubnetMappings);
      }),
      DisassociateSubnets: changing("DisassociateSubnets", (input, live) => {
        guarded(live, "SubnetChangeProtection");
        live.SubnetMappings = live.SubnetMappings.filter(
          ({ SubnetId }: any) => !input.SubnetIds.includes(SubnetId),
        );
      }),
      AssociateAvailabilityZones: changing(
        "AssociateAvailabilityZones",
        (input, live) =>
          live.AvailabilityZoneMappings.push(...input.AvailabilityZoneMappings),
      ),
      DisassociateAvailabilityZones: changing(
        "DisassociateAvailabilityZones",
        (input, live) => {
          const gone = input.AvailabilityZoneMappings.map(
            (zone: any) => zone.AvailabilityZone,
          );
          live.AvailabilityZoneMappings = live.AvailabilityZoneMappings.filter(
            (zone: any) => !gone.includes(zone.AvailabilityZone),
          );
        },
      ),
      UpdateFirewallDeleteProtection: setting(
        "UpdateFirewallDeleteProtection",
        "DeleteProtection",
      ),
      UpdateSubnetChangeProtection: setting(
        "UpdateSubnetChangeProtection",
        "SubnetChangeProtection",
      ),
      UpdateFirewallPolicyChangeProtection: setting(
        "UpdateFirewallPolicyChangeProtection",
        "FirewallPolicyChangeProtection",
      ),
      UpdateAvailabilityZoneChangeProtection: setting(
        "UpdateAvailabilityZoneChangeProtection",
        "AvailabilityZoneChangeProtection",
      ),
      UpdateFirewallDescription: setting(
        "UpdateFirewallDescription",
        "Description",
      ),
      UpdateFirewallEncryptionConfiguration: setting(
        "UpdateFirewallEncryptionConfiguration",
        "EncryptionConfiguration",
      ),
      UpdateFirewallAnalysisSettings: setting(
        "UpdateFirewallAnalysisSettings",
        "EnabledAnalysisTypes",
      ),
      TagResource({ Tags }) {
        tagged().Tags = [...(tagged().Tags ?? []), ...Tags];
      },
      UntagResource({ TagKeys }) {
        tagged().Tags = tagged().Tags.filter(
          ({ Key }: any) => !TagKeys.includes(Key),
        );
      },

      CreateRuleGroup(input) {
        group = input;
        failing("CreateRuleGroup");
        return {
          RuleGroupResponse: {
            RuleGroupArn: `${prefix}:stateful-rulegroup/${input.RuleGroupName}`,
          },
        };
      },
      DescribeRuleGroup() {
        const { RuleGroup, FirewallRuleGroup, IpsRuleGroup, ...rest } =
          exists(group);
        return {
          UpdateToken: `token-${version}`,
          RuleGroup,
          FirewallRuleGroup,
          IpsRuleGroup,
          RuleGroupResponse: { RuleGroupStatus: "ACTIVE", ...rest },
        };
      },
      UpdateRuleGroup({ UpdateToken, RuleGroupArn: _, ...input }) {
        failing("UpdateRuleGroup");
        if (UpdateToken !== `token-${version}`) {
          throw awsError("InvalidTokenException");
        }
        version++;
        const { RuleGroupName, Type, Capacity, Tags } = group!;
        group = { RuleGroupName, Type, Capacity, Tags, ...input };
      },
      DeleteRuleGroup() {
        failing("DeleteRuleGroup");
        group = undefined;
      },

      DescribeLoggingConfiguration: () => ({
        FirewallArn,
        LoggingConfiguration: {
          LogDestinationConfigs: logging.LogDestinationConfigs,
        },
        EnableMonitoringDashboard: logging.dashboard,
      }),
      UpdateLoggingConfiguration(input) {
        failing("UpdateLoggingConfiguration");
        const next = input.LoggingConfiguration.LogDestinationConfigs;
        const before = logging.LogDestinationConfigs;
        const ids = (list: any[]) => list.map((entry) => JSON.stringify(entry));
        const added = ids(next).filter((id) => !ids(before).includes(id));
        const gone = ids(before).filter((id) => !ids(next).includes(id));
        const kind = (id: string) => {
          const { LogType, LogDestinationType } = JSON.parse(id);
          return `${LogType} ${LogDestinationType}`;
        };
        const edit =
          added.length === 1 &&
          gone.length === 1 &&
          kind(added[0]!) === kind(gone[0]!);
        const dashboard = input.EnableMonitoringDashboard ?? logging.dashboard;
        const changes =
          (edit ? 1 : added.length + gone.length) +
          (dashboard === logging.dashboard ? 0 : 1);
        if (changes !== 1) throw awsError("InvalidRequestException");
        logging = { LogDestinationConfigs: next, dashboard };
      },

      DescribeResourcePolicy: () => ({ Policy: exists(policy) }),
      PutResourcePolicy({ Policy }) {
        policy = Policy;
      },
      DeleteResourcePolicy() {
        exists(policy);
        policy = undefined;
      },
    },
  );
  vi.stubEnv("AWS_REGION", "us-east-1");
});
afterEach(() => fake.restore());

const calls = () => fake.takeWrites().map(([call]) => call);

describe("NetworkFirewallFirewall", () => {
  type Config = NetworkFirewallFirewallCreateParams;
  const config: Config = {
    FirewallName: "shop",
    FirewallPolicyArn: policyArn("first"),
    VpcId: "vpc-1",
    SubnetMappings: [{ SubnetId: "subnet-a" }, { SubnetId: "subnet-b" }],
    DeleteProtection: false,
    SubnetChangeProtection: true,
    FirewallPolicyChangeProtection: true,
    Tags: { team: "shop" },
  };
  const deployOnly = (declared: Config) =>
    fake.deploy(() => {
      new NetworkFirewallFirewall("firewall", { config: declared });
    });
  const deploy = (changes: Partial<Config> = {}) =>
    deployOnly({ ...config, ...changes });
  const gateway: Config = {
    FirewallName: "shop",
    FirewallPolicyArn: policyArn("first"),
    TransitGatewayId: "tgw-1",
    AvailabilityZoneMappings: [{ AvailabilityZone: "use1-az1" }],
    AvailabilityZoneChangeProtection: false,
    DeleteProtection: false,
    SubnetChangeProtection: false,
    FirewallPolicyChangeProtection: false,
  };

  it("creates a firewall, waits for it and returns its endpoints", async () => {
    await deploy();
    expect(calls()).toEqual(["CreateFirewall"]);
    const [record] = await fake.runtime.state.values();
    expect(record!.output).toMatchObject({
      FirewallArn,
      EndpointIds: {
        "zone-of-subnet-a": "vpce-subnet-a",
        "zone-of-subnet-b": "vpce-subnet-b",
      },
    });
    // AWS can return the subnets in another order, with a default.
    firewall!.SubnetMappings.reverse();
    firewall!.SubnetMappings[0].IPAddressType = "IPV4";
    await deploy();
    expect(calls()).toEqual([]);
  });

  it("opens the protections for a change, and closes them after it", async () => {
    await deploy();
    fake.takeWrites();
    const change = {
      FirewallPolicyArn: policyArn("second"),
      SubnetMappings: [{ SubnetId: "subnet-b" }, { SubnetId: "subnet-c" }],
    };
    await expect(deploy(change)).rejects.toThrow(
      "set FirewallPolicyChangeProtection to false",
    );
    expect(calls()).toEqual([]);

    await deploy({
      ...change,
      SubnetChangeProtection: false,
      FirewallPolicyChangeProtection: false,
    });
    expect(calls()).toEqual([
      "UpdateSubnetChangeProtection",
      "UpdateFirewallPolicyChangeProtection",
      "AssociateFirewallPolicy",
      "AssociateSubnets",
      "DisassociateSubnets",
    ]);
    expect(firewall).toMatchObject(change);
    await deploy(change);
    expect(calls()).toEqual([
      "UpdateSubnetChangeProtection",
      "UpdateFirewallPolicyChangeProtection",
    ]);
  }, 20_000);

  it("changes each other setting with its own call", async () => {
    await deploy();
    fake.takeWrites();
    const change = {
      Description: "The firewall",
      EnabledAnalysisTypes: ["TLS_SNI"],
      EncryptionConfiguration: { Type: "CUSTOMER_KMS", KeyId: "key-1" },
      Tags: { owner: "me" },
    } satisfies Partial<Config>;
    await deploy(change);
    expect(calls()).toEqual([
      "UpdateFirewallDescription",
      "UpdateFirewallEncryptionConfiguration",
      "UpdateFirewallAnalysisSettings",
      "UntagResource",
      "TagResource",
    ]);
    expect(firewall).toMatchObject({
      ...change,
      Tags: [{ Key: "owner", Value: "me" }],
    });
  }, 20_000);

  it("continues a change that a failure interrupted", async () => {
    await deploy({ SubnetChangeProtection: false });
    fake.takeWrites();
    const change = {
      SubnetChangeProtection: false,
      SubnetMappings: [{ SubnetId: "subnet-c" }],
    };
    failures.DisassociateSubnets = [awsError("InvalidRequestException")];
    await expect(deploy(change)).rejects.toThrow();
    expect(calls()).toEqual(["AssociateSubnets", "DisassociateSubnets"]);
    await deploy(change);
    expect(calls()).toEqual(["DisassociateSubnets"]);
    expect(firewall!.SubnetMappings).toEqual(change.SubnetMappings);
  });

  it("reads again when a token or an answer is out of date", async () => {
    await deploy();
    fake.takeWrites();
    failures.UpdateFirewallDescription = [awsError("InvalidTokenException")];
    const before = structuredClone(firewall);
    const old = (live: any) => Object.assign(live, before);
    reads = [() => {}, () => {}, () => {}, old, old];
    await deploy({ Description: "new" });
    expect(calls()).toEqual([
      "UpdateFirewallDescription",
      "UpdateFirewallDescription",
    ]);

    // AWS accepts the change, but never makes it.
    const describe = structuredClone(firewall);
    reads = Array.from(
      { length: 20 },
      () => (live: any) => Object.assign(live, describe),
    );
    await expect(deploy({ Description: "newer" })).rejects.toThrow(
      "AWS accepted the change of Description",
    );
    expect(calls()).toEqual(["UpdateFirewallDescription"]);
  });

  it("repairs what someone changed, and not what they protected", async () => {
    await deploy({ FirewallPolicyChangeProtection: false });
    fake.takeWrites();
    firewall!.FirewallPolicyArn = policyArn("other");
    firewall!.FirewallPolicyChangeProtection = true;
    firewall!.DeleteProtection = true;
    await deploy({ FirewallPolicyChangeProtection: false });
    expect(calls()).toEqual([
      "UpdateFirewallDeleteProtection",
      "UpdateFirewallPolicyChangeProtection",
      "AssociateFirewallPolicy",
    ]);

    // Config keeps the protection on, so deploy doesn't turn it off.
    await deploy();
    fake.takeWrites();
    firewall!.SubnetMappings.pop();
    await expect(deploy()).rejects.toThrow("SubnetChangeProtection to false");
    expect(calls()).toEqual([]);
  });

  it("changes the zones of a firewall of a transit gateway", async () => {
    await deployOnly(gateway);
    firewall!.AvailabilityZoneChangeProtection = undefined;
    fake.takeWrites();
    await deployOnly(gateway);
    expect(calls()).toEqual([]);
    const AvailabilityZoneMappings = [{ AvailabilityZone: "use1-az2" }];
    await deployOnly({ ...gateway, AvailabilityZoneMappings });
    expect(calls()).toEqual([
      "AssociateAvailabilityZones",
      "DisassociateAvailabilityZones",
    ]);
    expect(firewall!.AvailabilityZoneMappings).toEqual(
      AvailabilityZoneMappings,
    );
  });

  it("waits for the owner of a transit gateway, who can refuse", async () => {
    const attachment =
      (TransitGatewayAttachmentStatus: string) => (_: any, status: any) => {
        status.Status = "PROVISIONING";
        status.TransitGatewayAttachmentSyncState = {
          AttachmentId: "tgw-attach-1",
          TransitGatewayAttachmentStatus,
        };
      };
    readsAfterCreate = [
      attachment("PENDING_ACCEPTANCE"),
      attachment("REJECTED"),
    ];
    await expect(deployOnly(gateway)).rejects.toThrow(
      "REJECTED for its transit",
    );
    expect(JSON.stringify(fake.events)).toContain("to accept the attachment");
    expect(await fake.runtime.state.values()).toHaveLength(1);
  });

  it("never takes over a firewall, also not after a lost answer", async () => {
    firewall = { ...config, FirewallArn, NumberOfAssociations: 0 };
    await expect(deploy()).rejects.toThrow("already exists");
    await fake.destroy();
    expect(calls()).toEqual([]);

    firewall = undefined;
    failures.CreateFirewall = [awsError("InternalServerError", "", 500)];
    await expect(deploy()).rejects.toThrow();
    await expect(deploy()).rejects.toThrow("already exists");
    await fake.destroy().catch(() => {});
    expect(firewall).toBeDefined();
    expect(calls()).toEqual(["CreateFirewall"]);
  });

  it.each([{ VpcId: "vpc-2" }, { FirewallName: "other" }])(
    "refuses to replace a firewall for %j",
    async (change) => {
      await deploy();
      fake.takeWrites();
      await expect(deploy(change)).rejects.toThrow();
      expect(calls()).toEqual([]);
    },
  );

  it.each([
    [{ TransitGatewayId: "tgw-1" }, "either VpcId or TransitGatewayId"],
    [{ SubnetMappings: undefined }, "needs SubnetMappings"],
    [
      { AvailabilityZoneChangeProtection: true },
      "Only a firewall of a transit",
    ],
  ])("refuses %j", async (change, message) => {
    await expect(deploy(change)).rejects.toThrow(message);
    expect(calls()).toEqual([]);
  });

  it("deletes a firewall only if nothing protects or uses it", async () => {
    await deploy();
    fake.takeWrites();
    firewall!.DeleteProtection = true;
    await expect(fake.destroy()).rejects.toThrow("has deletion protection");
    firewall!.DeleteProtection = false;
    firewall!.NumberOfAssociations = 2;
    await expect(fake.destroy()).rejects.toThrow("still have 2 endpoints");
    firewall!.NumberOfAssociations = 0;
    expect(calls()).toEqual([]);
    failures.DeleteFirewall = [
      awsError("InvalidOperationException", "Logging is on."),
    ];
    await expect(fake.destroy()).rejects.toThrow("Turn off its logging");
    await fake.destroy();
    expect(firewall).toBeUndefined();
    expect(calls()).toEqual(["DeleteFirewall", "DeleteFirewall"]);
  });
});

describe("NetworkFirewallRuleGroup", () => {
  type Config = NetworkFirewallRuleGroupCreateParams;
  const rules = (RulesString: string): Config["RuleGroup"] => ({
    RulesSource: { RulesString },
    StatefulRuleOptions: { RuleOrder: "STRICT_ORDER" },
  });
  const RulesString = 'pass tcp any any -> any 443 (msg:"web"; sid:1;)';
  const config: Config = {
    RuleGroupName: "web",
    Type: "STATEFUL",
    Capacity: 100,
    RuleGroup: rules(RulesString),
  };
  const deploy = (changes: Partial<Config> = {}) =>
    fake.deploy(() => {
      new NetworkFirewallRuleGroup("rules", {
        config: { ...config, ...changes },
      });
    });

  it("creates a rule group, and then sees no difference", async () => {
    await deploy();
    expect(calls()).toEqual(["CreateRuleGroup"]);
    group!.RuleGroup.RulesSource.RulesString += "\n";
    group!.RuleGroup.RuleVariables = {};
    await deploy();
    expect(calls()).toEqual([]);
  });

  it("sends back what config doesn't set", async () => {
    await deploy();
    const kept = {
      EncryptionConfiguration: { Type: "CUSTOMER_KMS", KeyId: "key-1" },
      SourceMetadata: { SourceArn: `${prefix}:stateful-rulegroup/source` },
      SummaryConfiguration: { RuleOptions: ["SID"] },
    };
    Object.assign(group!, kept);
    fake.takeWrites();
    failures.UpdateRuleGroup = [awsError("InvalidTokenException")];
    const next = RulesString.replace("443", "8443");
    await deploy({ RuleGroup: rules(next), Tags: { team: "shop" } });
    const writes = fake.takeWrites();
    expect(writes.map(([call]) => call)).toEqual([
      "UpdateRuleGroup",
      "UpdateRuleGroup",
      "TagResource",
    ]);
    expect(writes[1]![1]).toMatchObject({
      ...kept,
      RuleGroup: rules(next),
      Description: "",
    });
  });

  it("keeps the variables and the source token that someone else added", async () => {
    const SourceArn = `${prefix}:stateful-rulegroup/source`;
    const set = (...Definition: string[]) => ({ Definition });
    const own = (text: string): Partial<Config> => ({
      RuleGroup: {
        ...rules(text)!,
        RuleVariables: { IPSets: { HOME: set("10.0.0.0/8") } },
      },
      SourceMetadata: { SourceArn },
    });
    await deploy(own(RulesString));
    const SourceUpdateToken = "11111111-2222-3333-4444-555555555555";
    group!.SourceMetadata.SourceUpdateToken = SourceUpdateToken;
    group!.RuleGroup.RuleVariables.IPSets.THEIRS = set("192.0.2.0/24");
    group!.RuleGroup.RuleVariables.PortSets = { WEB: set("443") };
    const ReferenceSets = {
      IPSetReferences: { LIST: { ReferenceArn: `${prefix}:list` } },
    };
    group!.RuleGroup.ReferenceSets = ReferenceSets;
    const next = RulesString.replace("443", "8443");
    await deploy(own(next));
    expect(group!.RuleGroup).toEqual({
      ...rules(next),
      RuleVariables: {
        IPSets: { HOME: set("10.0.0.0/8"), THEIRS: set("192.0.2.0/24") },
        PortSets: { WEB: set("443") },
      },
      ReferenceSets,
    });
    expect(group!.SourceMetadata).toEqual({ SourceArn, SourceUpdateToken });
    // The token is for the version of one source.
    const other = { SourceArn: `${SourceArn}-2` };
    await deploy({ ...own(next), SourceMetadata: other });
    expect(group!.SourceMetadata).toEqual(other);
  });

  it("hides what someone else added in an error", async () => {
    await deploy();
    group!.RuleGroup.RuleVariables = {
      IPSets: { THEIRS: { Definition: ["192.0.2.0/24"] } },
    };
    failures.UpdateRuleGroup = [
      awsError("InvalidRequestException", "Bad value 192.0.2.0/24"),
    ];
    await expect(deploy({ Description: "x" })).rejects.toThrow(
      /Bad value (?!192).*RuleGroup/,
    );
    expect(JSON.stringify(fake.events)).not.toContain("192.0.2.0");
  });

  const stateful = (...actions: string[]) => ({
    RulesSource: {
      StatefulRules: actions.map((Action, index) => ({
        Action,
        Header: {
          Protocol: "TCP",
          Source: "ANY",
          SourcePort: "ANY",
          Direction: "FORWARD",
          Destination: "ANY",
          DestinationPort: "ANY",
        },
        RuleOptions: [{ Keyword: "sid", Settings: [String(index + 1)] }],
      })),
    },
  });

  it("repairs rules in another order, and ones that someone added", async () => {
    const RuleGroup = stateful("PASS", "DROP") as Config["RuleGroup"];
    await deploy({ RuleGroup });
    fake.takeWrites();
    await deploy({ RuleGroup });
    expect(calls()).toEqual([]);
    group!.RuleGroup.RulesSource.StatefulRules.reverse();
    await deploy({ RuleGroup });
    expect(calls()).toEqual(["UpdateRuleGroup"]);
    group!.RuleGroup = stateful("PASS", "DROP", "PASS");
    await deploy({ RuleGroup });
    expect(group!.RuleGroup).toEqual(RuleGroup);
  });

  it("compares stateless rules by their priority", async () => {
    const rule = (Priority: number, action: string) => ({
      Priority,
      RuleDefinition: {
        MatchAttributes: { Protocols: [6, 17] },
        Actions: [action],
      },
    });
    const stateless = (...list: ReturnType<typeof rule>[]) => ({
      RulesSource: { StatelessRulesAndCustomActions: { StatelessRules: list } },
    });
    const change = {
      Type: "STATELESS" as const,
      RuleGroup: stateless(rule(2, "aws:drop"), rule(1, "aws:pass")),
    };
    await deploy(change);
    fake.takeWrites();
    group!.RuleGroup = stateless(rule(1, "aws:pass"), rule(2, "aws:drop"));
    await deploy(change);
    expect(calls()).toEqual([]);
    group!.RuleGroup = stateless(rule(1, "aws:drop"), rule(2, "aws:pass"));
    await deploy(change);
    expect(calls()).toEqual(["UpdateRuleGroup"]);
  });

  it("keeps the custom actions of a stateless group that someone added", async () => {
    const stateless = (action: string) => ({
      StatelessRules: [
        {
          Priority: 1,
          RuleDefinition: {
            MatchAttributes: { Protocols: [6] },
            Actions: [action],
          },
        },
      ],
    });
    const change = (action: string) => ({
      Type: "STATELESS" as const,
      RuleGroup: {
        RulesSource: { StatelessRulesAndCustomActions: stateless(action) },
      },
    });
    await deploy(change("aws:pass"));
    const CustomActions = [
      {
        ActionName: "Count",
        ActionDefinition: {
          PublishMetricAction: { Dimensions: [{ Value: "x" }] },
        },
      },
    ];
    Object.assign(group!.RuleGroup.RulesSource.StatelessRulesAndCustomActions, {
      CustomActions,
    });
    await deploy(change("aws:drop"));
    expect(group!.RuleGroup.RulesSource).toEqual({
      StatelessRulesAndCustomActions: {
        ...stateless("aws:drop"),
        CustomActions,
      },
    });
  });

  it("refuses changes whose effect AWS doesn't describe", async () => {
    const RuleVariables = { IPSets: { HOME: { Definition: ["10.0.0.0/8"] } } };
    const full: Partial<Config> = {
      RuleGroup: { ...rules(RulesString)!, RuleVariables },
      SummaryConfiguration: { RuleOptions: ["SID"] },
    };
    await deploy(full);
    fake.takeWrites();
    await expect(deploy({ ...full, ...config })).rejects.toThrow(
      "RuleGroup.RuleVariables",
    );
    await expect(
      deploy({ ...full, SummaryConfiguration: undefined }),
    ).rejects.toThrow("SummaryConfiguration");
    await expect(
      deploy({
        ...full,
        RuleGroup: {
          ...full.RuleGroup!,
          StatefulRuleOptions: { RuleOrder: "DEFAULT_ACTION_ORDER" },
        },
      }),
    ).rejects.toThrow("can't change the RuleOrder");
    await expect(deploy({ ...full, Capacity: 200 })).rejects.toThrow();
    expect(calls()).toEqual([]);
  });

  it.each([
    [{ Type: "IPS" }, "needs its rules in IpsRuleGroup"],
    [{ Type: "STATELESS" }, "Only a rule group of the type STATELESS"],
    [{ IpsRuleGroup: { RulesSource: { RulesString } } }, "takes its rules in"],
  ])("refuses rules of another type with %j", async (change, message) => {
    const { RuleGroup } = config;
    await expect(
      deploy({
        RuleGroup:
          "Type" in change && change.Type === "IPS" ? undefined : RuleGroup,
        ...(change as Partial<Config>),
      }),
    ).rejects.toThrow(message);
    expect(calls()).toEqual([]);
  });

  it("takes no credential", async () => {
    vi.stubEnv("TOKEN", "hunter2");
    await expect(
      fake.deploy(() => {
        const token = new sources.Env("token", {
          config: { key: "TOKEN", version: "1" },
        });
        new NetworkFirewallRuleGroup("rules", {
          config: {
            ...config,
            RuleGroup: {
              RulesSource: { RulesString: token.credentials.value as never },
            },
          },
        });
      }),
    ).rejects.toThrow(/can't take a credential/);
    expect(calls()).toEqual([]);
  });

  it("never takes over a group, and says why AWS keeps one", async () => {
    group = { ...config };
    await expect(deploy()).rejects.toThrow("already exists");
    await fake.destroy();
    expect(calls()).toEqual([]);
    group = undefined;
    await deploy();
    failures.DeleteRuleGroup = [awsError("InvalidOperationException")];
    await expect(fake.destroy()).rejects.toThrow("Remove it from each");
    await fake.destroy();
    expect(group).toBeUndefined();
  });
});

describe("NetworkFirewallLoggingConfiguration", () => {
  type Config = NetworkFirewallLoggingConfigurationSchema["CreateParams"];
  type Destination = Config["LogDestinationConfigs"][number];
  const s3 = (LogType: Destination["LogType"], bucketName: string) =>
    ({
      LogType,
      LogDestinationType: "S3",
      LogDestination: { bucketName },
    }) as const;
  const logs = {
    LogType: "FLOW",
    LogDestinationType: "CloudWatchLogs",
    LogDestination: { logGroup: "flows" },
  } as const;
  const deploy = (
    LogDestinationConfigs: Destination[],
    EnableMonitoringDashboard?: boolean,
  ) =>
    fake.deploy(() => {
      new NetworkFirewallLoggingConfiguration("logs", {
        config: {
          FirewallArn,
          LogDestinationConfigs,
          EnableMonitoringDashboard,
        },
      });
    });

  it("makes one change with each call", async () => {
    await deploy([s3("ALERT", "a"), logs], true);
    expect(calls()).toHaveLength(3);
    expect(logging).toEqual({
      LogDestinationConfigs: [s3("ALERT", "a"), logs],
      dashboard: true,
    });
    logging.LogDestinationConfigs.reverse();
    await deploy([s3("ALERT", "a"), logs], true);
    expect(calls()).toEqual([]);

    // One bucket in place, and the other destination of a new type.
    await deploy([s3("ALERT", "b"), s3("FLOW", "f")], false);
    expect(calls()).toHaveLength(4);
    expect(logging.LogDestinationConfigs).toEqual(
      expect.arrayContaining([s3("ALERT", "b"), s3("FLOW", "f")]),
    );
    expect(logging.dashboard).toBe(false);
  });

  it("finishes a create that failed after the first destination", async () => {
    failures.UpdateLoggingConfiguration = [];
    const wanted = [s3("ALERT", "a"), logs];
    const sends: Error[] = failures.UpdateLoggingConfiguration;
    // The first call works and the second one doesn't.
    sends.shift = () => {
      sends.shift = () => {
        sends.shift = Array.prototype.shift;
        return awsError("InvalidRequestException");
      };
      return undefined;
    };
    await expect(deploy(wanted)).rejects.toThrow();
    expect(logging.LogDestinationConfigs).toEqual([wanted[0]]);
    await deploy(wanted);
    expect(logging.LogDestinationConfigs).toEqual(wanted);
    await fake.destroy();
    expect(logging.LogDestinationConfigs).toEqual([]);
  });

  it("never changes the logging of someone else", async () => {
    logging.LogDestinationConfigs = [logs];
    await expect(deploy([s3("ALERT", "a")])).rejects.toThrow(
      "already writes logs",
    );
    await fake.destroy();
    expect(calls()).toEqual([]);
  });

  it("removes the destinations, and the dashboard that it turned on", async () => {
    await deploy([s3("ALERT", "a"), logs], true);
    fake.takeWrites();
    await expect(deploy([s3("ALERT", "a"), logs])).rejects.toThrow(
      "Set EnableMonitoringDashboard to false",
    );
    await fake.destroy();
    expect(calls()).toHaveLength(3);
    expect(logging).toEqual({ LogDestinationConfigs: [], dashboard: false });
  });
});

describe("NetworkFirewallResourcePolicy", () => {
  const document = (account: string) => ({
    Version: "2012-10-17" as const,
    Statement: [
      {
        Effect: "Allow" as const,
        Principal: { AWS: account },
        Action: ["network-firewall:ListFirewallPolicies"],
        Resource: policyArn("first"),
      },
    ],
  });
  const deploy = (account = "111122223333") =>
    fake.deploy(() => {
      new NetworkFirewallResourcePolicy("share", {
        config: { ResourceArn: policyArn("first"), Policy: document(account) },
      });
    });

  it("shares a policy, and changes and removes the share", async () => {
    await deploy();
    await deploy();
    expect(calls()).toEqual(["PutResourcePolicy"]);
    await deploy("444455556666");
    expect(JSON.parse(policy!)).toEqual(document("444455556666"));
    await fake.destroy();
    expect(policy).toBeUndefined();
  });

  it("never changes a policy of someone else", async () => {
    policy = JSON.stringify(document("444455556666"));
    await expect(deploy()).rejects.toThrow("already has a policy");
    await fake.destroy();
    expect(calls()).toEqual([]);
  });
});
