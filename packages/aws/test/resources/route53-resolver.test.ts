import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  Route53ResolverFirewallConfig,
  Route53ResolverFirewallDomainList,
  Route53ResolverFirewallRule,
  Route53ResolverFirewallRuleGroup,
  Route53ResolverFirewallRuleGroupAssociation,
  Route53ResolverFirewallRuleGroupPolicy,
  Route53ResolverResolverConfig,
  Route53ResolverResolverDnssecConfig,
  Route53ResolverResolverEndpoint,
  Route53ResolverResolverQueryLogConfigPolicy,
  Route53ResolverResolverRulePolicy,
  type Route53ResolverFirewallDomainListCreateParams,
  type Route53ResolverFirewallRuleCreateParams,
  type Route53ResolverFirewallRuleGroupAssociationCreateParams,
  type Route53ResolverResolverEndpointCreateParams,
} from "src/resources/route53resolver";
import { awsError, fakeDeploys, sdkClient } from "./fake-aws-deploy";

type Live = Record<string, any>;

const account = "arn:aws:route53resolver:us-east-1:123456789012";
const vpc = "vpc-0a";

/** What is in AWS, by ID. */
let groups: Record<string, Live>;
let lists: Record<string, Live>;
let associations: Record<string, Live>;
let endpoints: Record<string, Live>;
let rules: Live[];
let tags: Record<string, Live[]>;
let policies: Record<string, string>;
/** The settings of the VPC, and the states that the next reads show. */
let settings: Record<string, string | undefined>;
let states: Record<string, string[]>;
/** The states that the next reads of a resource show. */
let busy: string[];
/** Errors of the next calls: before the call changes anything, and after it. */
let refusals: Record<string, Error[]>;
let lost: Record<string, number>;
let count: number;
let fake: ReturnType<typeof fakeDeploys>;

const missing = () => awsError("ResourceNotFoundException");
const conflict = () => awsError("ConflictException");
const exists = <T>(value: T | undefined): T => {
  if (value === undefined) throw missing();
  return value;
};
const withStatus = (live: Live, done = "COMPLETE") => ({
  ...live,
  Status: busy.shift() ?? live.Status ?? done,
});
/** A call that can fail, or whose answer can be lost after it has worked. */
const changing =
  (call: string, apply: (input: any) => unknown) => (input: any) => {
    const refusal = refusals[call]?.shift();
    if (refusal) throw refusal;
    const answer = apply(input);
    if (lost[call]) {
      lost[call]--;
      throw awsError("InternalServiceErrorException", "No answer", 500);
    }
    return answer;
  };
const make = (into: Record<string, Live>, prefix: string, input: Live) => {
  const replay = Object.values(into).find(
    (other) => other.CreatorRequestId === input.CreatorRequestId,
  );
  if (replay) return replay;
  const Id = `${prefix}-${++count}`;
  const { Tags, ...rest } = input;
  into[Id] = { ...rest, Id, Arn: `${account}:x/${Id}` };
  tags[into[Id].Arn] = Tags ?? [];
  return into[Id];
};
const drop = (from: Record<string, Live>, Id: string) => {
  exists(from[Id]);
  delete from[Id];
};
const addressOf = (input: any) =>
  rules.find((rule) =>
    input.FirewallThreatProtectionId
      ? rule.FirewallThreatProtectionId === input.FirewallThreatProtectionId
      : rule.FirewallDomainListId === input.FirewallDomainListId &&
        rule.Qtype === input.Qtype,
  );
const state = (name: string) => states[name]?.shift() ?? settings[name];
const putPolicy = (name: string) =>
  changing(`Put${name}`, (input) => void (policies[input.Arn] = input[name]));
const getPolicy =
  (name: string, code = "UnknownResourceException") =>
  ({ Arn }: any) => {
    if (policies[Arn] === undefined) throw awsError(code);
    return { [name]: policies[Arn] };
  };

beforeEach(() => {
  groups = {};
  lists = {};
  associations = {};
  endpoints = {};
  rules = [];
  tags = {};
  policies = {};
  settings = {
    FirewallFailOpen: undefined,
    AutodefinedReverse: "ENABLED",
    ValidationStatus: "DISABLED",
  };
  states = {};
  busy = [];
  refusals = {};
  lost = {};
  count = 0;
  fake = fakeDeploys(
    sdkClient("route53resolver", "Route53ResolverClient"),
    [
      Route53ResolverFirewallConfig,
      Route53ResolverFirewallDomainList,
      Route53ResolverFirewallRule,
      Route53ResolverFirewallRuleGroup,
      Route53ResolverFirewallRuleGroupAssociation,
      Route53ResolverFirewallRuleGroupPolicy,
      Route53ResolverResolverConfig,
      Route53ResolverResolverDnssecConfig,
      Route53ResolverResolverEndpoint,
      Route53ResolverResolverQueryLogConfigPolicy,
      Route53ResolverResolverRulePolicy,
    ],
    {
      ListTagsForResource: ({ ResourceArn, NextToken }) =>
        // One tag on each page.
        ({
          Tags: tags[ResourceArn]!.slice(Number(NextToken ?? 0)).slice(0, 1),
          NextToken:
            Number(NextToken ?? 0) + 1 < tags[ResourceArn]!.length
              ? String(Number(NextToken ?? 0) + 1)
              : undefined,
        }),
      TagResource({ ResourceArn, Tags }) {
        const names = Tags.map(({ Key }: Live) => Key);
        tags[ResourceArn] = [
          ...tags[ResourceArn]!.filter(({ Key }) => !names.includes(Key)),
          ...Tags,
        ];
      },
      UntagResource({ ResourceArn, TagKeys }) {
        tags[ResourceArn] = tags[ResourceArn]!.filter(
          ({ Key }) => !TagKeys.includes(Key),
        );
      },

      CreateFirewallRuleGroup: changing("CreateFirewallRuleGroup", (input) => ({
        FirewallRuleGroup: make(groups, "rslvr-frg", input),
      })),
      GetFirewallRuleGroup: ({ FirewallRuleGroupId }) => ({
        FirewallRuleGroup: withStatus(exists(groups[FirewallRuleGroupId])),
      }),
      ListFirewallRuleGroups: () => ({
        FirewallRuleGroups: Object.values(groups),
      }),
      DeleteFirewallRuleGroup: changing("DeleteFirewallRuleGroup", (input) =>
        drop(groups, input.FirewallRuleGroupId),
      ),

      CreateFirewallDomainList: changing(
        "CreateFirewallDomainList",
        (input) => ({
          FirewallDomainList: make(lists, "rslvr-fdl", {
            ...input,
            domains: [],
          }),
        }),
      ),
      GetFirewallDomainList: ({ FirewallDomainListId }) => ({
        FirewallDomainList: withStatus(exists(lists[FirewallDomainListId])),
      }),
      ListFirewallDomainLists: () => ({
        FirewallDomainLists: Object.values(lists),
      }),
      ListFirewallDomains: ({ FirewallDomainListId }) => ({
        // AWS can write a domain in another way.
        Domains: exists(lists[FirewallDomainListId]).domains.map(
          (domain: string) => `${domain.toLowerCase()}.`,
        ),
      }),
      UpdateFirewallDomains: changing("UpdateFirewallDomains", (input) => {
        const list = exists(lists[input.FirewallDomainListId]);
        const names = input.Domains.map((name: string) =>
          name.replace(/\.$/, ""),
        );
        expect(names.length).toBeLessThanOrEqual(1_000);
        if (input.Operation === "ADD") list.domains.push(...names);
        else {
          list.domains = list.domains.filter(
            (domain: string) => !names.includes(domain.toLowerCase()),
          );
        }
        return { Status: busy.length > 0 ? "UPDATING" : "COMPLETE" };
      }),
      DeleteFirewallDomainList: changing("DeleteFirewallDomainList", (input) =>
        drop(lists, input.FirewallDomainListId),
      ),

      AssociateFirewallRuleGroup: changing(
        "AssociateFirewallRuleGroup",
        (input) => ({
          FirewallRuleGroupAssociation: make(
            associations,
            "rslvr-frgassoc",
            input,
          ),
        }),
      ),
      GetFirewallRuleGroupAssociation: (input) => ({
        FirewallRuleGroupAssociation: withStatus(
          exists(associations[input.FirewallRuleGroupAssociationId]),
        ),
      }),
      ListFirewallRuleGroupAssociations: (input) => ({
        FirewallRuleGroupAssociations: Object.values(associations).filter(
          (live) =>
            live.VpcId === input.VpcId &&
            live.FirewallRuleGroupId === input.FirewallRuleGroupId,
        ),
      }),
      UpdateFirewallRuleGroupAssociation: changing(
        "UpdateFirewallRuleGroupAssociation",
        ({ FirewallRuleGroupAssociationId, ...input }) => {
          const live = exists(associations[FirewallRuleGroupAssociationId]);
          if (live.MutationProtection === "ENABLED" && "Priority" in input) {
            throw conflict();
          }
          Object.assign(live, input);
        },
      ),
      DisassociateFirewallRuleGroup: changing(
        "DisassociateFirewallRuleGroup",
        (input) => drop(associations, input.FirewallRuleGroupAssociationId),
      ),

      CreateFirewallRule: changing("CreateFirewallRule", (input) => {
        const replay = rules.find(
          (rule) => rule.CreatorRequestId === input.CreatorRequestId,
        );
        if (replay) return { FirewallRule: replay };
        const rule: Live = { ...input };
        if (!input.FirewallDomainListId) {
          rule.FirewallThreatProtectionId = `threat-${++count}`;
        }
        if (input.FirewallRuleType?.AutoAllowlist) {
          rule.FirewallRuleType = {
            AutoAllowlist: {
              ...input.FirewallRuleType.AutoAllowlist,
              AutoAllowlistFirewallDomainListId: "rslvr-fdl-auto",
            },
          };
        }
        rules.push(rule);
        return { FirewallRule: rule };
      }),
      ListFirewallRules: ({ FirewallRuleGroupId }) => ({
        FirewallRules: rules
          .filter((rule) => rule.FirewallRuleGroupId === FirewallRuleGroupId)
          .map((rule) => withStatus(rule)),
      }),
      UpdateFirewallRule: changing("UpdateFirewallRule", (input) => {
        const live = exists(addressOf(input));
        for (const name of Object.keys(live)) {
          // What an update leaves out is gone.
          if (/^(Block|FirewallDomainRed|Confid)/.test(name)) delete live[name];
        }
        Object.assign(live, input);
      }),
      DeleteFirewallRule: changing("DeleteFirewallRule", (input) => {
        rules = rules.filter((rule) => rule !== exists(addressOf(input)));
      }),

      GetFirewallConfig: () => ({
        FirewallConfig: { FirewallFailOpen: state("FirewallFailOpen") },
      }),
      UpdateFirewallConfig: changing("UpdateFirewallConfig", (input) => {
        settings.FirewallFailOpen = input.FirewallFailOpen;
      }),
      GetResolverConfig: () => ({
        ResolverConfig: { AutodefinedReverse: state("AutodefinedReverse") },
      }),
      UpdateResolverConfig: changing("UpdateResolverConfig", (input) => {
        settings.AutodefinedReverse = input.AutodefinedReverseFlag.replace(
          /BLE$/,
          "BLED",
        );
      }),
      GetResolverDnssecConfig: () => ({
        ResolverDNSSECConfig: { ValidationStatus: state("ValidationStatus") },
      }),
      UpdateResolverDnssecConfig: changing(
        "UpdateResolverDnssecConfig",
        (input) => {
          settings.ValidationStatus = input.Validation.replace(/BLE$/, "BLED");
        },
      ),

      GetFirewallRuleGroupPolicy: getPolicy(
        "FirewallRuleGroupPolicy",
        "ResourceNotFoundException",
      ),
      PutFirewallRuleGroupPolicy: putPolicy("FirewallRuleGroupPolicy"),
      GetResolverRulePolicy: getPolicy("ResolverRulePolicy"),
      PutResolverRulePolicy: putPolicy("ResolverRulePolicy"),
      GetResolverQueryLogConfigPolicy: getPolicy(
        "ResolverQueryLogConfigPolicy",
      ),
      PutResolverQueryLogConfigPolicy: putPolicy(
        "ResolverQueryLogConfigPolicy",
      ),

      CreateResolverEndpoint: changing("CreateResolverEndpoint", (input) => {
        const made = make(endpoints, "rslvr-in", input);
        made.HostVPCId = vpc;
        made.addresses ??= input.IpAddresses.map(attached);
        return { ResolverEndpoint: made };
      }),
      GetResolverEndpoint: ({ ResolverEndpointId }) => ({
        ResolverEndpoint: withStatus(
          exists(endpoints[ResolverEndpointId]),
          "OPERATIONAL",
        ),
      }),
      ListResolverEndpoints: () => ({
        ResolverEndpoints: Object.values(endpoints),
      }),
      ListResolverEndpointIpAddresses: ({ ResolverEndpointId }) => ({
        // AWS has an order of its own.
        IpAddresses: exists(
          endpoints[ResolverEndpointId],
        ).addresses.toReversed(),
      }),
      UpdateResolverEndpoint: changing(
        "UpdateResolverEndpoint",
        ({ ResolverEndpointId, UpdateIpAddresses = [], ...input }) => {
          const live = exists(endpoints[ResolverEndpointId]);
          Object.assign(live, input);
          for (const { IpId, Ipv6 } of UpdateIpAddresses) {
            live.addresses.find((entry: Live) => entry.IpId === IpId).Ipv6 =
              Ipv6;
          }
        },
      ),
      AssociateResolverEndpointIpAddress: changing(
        "AssociateResolverEndpointIpAddress",
        ({ ResolverEndpointId, IpAddress }) => {
          const added = attached(IpAddress);
          if (IpAddress.Ip === "10.0.0.66") added.Status = "FAILED_CREATION";
          exists(endpoints[ResolverEndpointId]).addresses.push(added);
        },
      ),
      DisassociateResolverEndpointIpAddress: changing(
        "DisassociateResolverEndpointIpAddress",
        ({ ResolverEndpointId, IpAddress }) => {
          const live = exists(endpoints[ResolverEndpointId]);
          exists(
            live.addresses.find(({ IpId }: Live) => IpId === IpAddress.IpId),
          );
          live.addresses = live.addresses.filter(
            ({ IpId }: Live) => IpId !== IpAddress.IpId,
          );
          if (live.addresses.length < 2) {
            throw awsError("InvalidRequestException");
          }
        },
      ),
      DeleteResolverEndpoint: changing("DeleteResolverEndpoint", (input) =>
        drop(endpoints, input.ResolverEndpointId),
      ),
    },
  );
  vi.stubEnv("AWS_REGION", "us-east-1");
});
afterEach(() => fake.restore());

const attached = (entry: Live): Live => ({
  Ip: `10.0.9.${++count}`,
  ...entry,
  IpId: `rni-${++count}`,
  Status: "ATTACHED",
});
const calls = () => fake.takeWrites().map(([call]) => call);
const only = (live: Record<string, Live>) => Object.values(live)[0]!;
const output = async () =>
  (await fake.runtime.state.values())[0]!.output as Live;

describe("Route53ResolverFirewallRuleGroup", () => {
  const deploy = (Tags?: Record<string, string>) =>
    fake.deploy(() => {
      new Route53ResolverFirewallRuleGroup("group", {
        config: { Name: "shop", Tags },
      });
    });

  it("creates a group, waits for it and changes its tags", async () => {
    busy = ["UPDATING"];
    await deploy({ team: "shop", old: "1", "old:2": "2" });
    expect(calls()).toEqual(["CreateFirewallRuleGroup"]);
    expect(await output()).toMatchObject({ Id: "rslvr-frg-1" });
    await deploy({ team: "dns" });
    expect(calls()).toEqual(["UntagResource", "TagResource"]);
    expect(only(tags as any)).toEqual([{ Key: "team", Value: "dns" }]);
    await deploy({ team: "dns" });
    expect(calls()).toEqual([]);
  });

  it("finds the group that it made when the answer is lost", async () => {
    lost.CreateFirewallRuleGroup = 1;
    await deploy();
    expect(calls()).toEqual(["CreateFirewallRuleGroup"]);
    expect(Object.keys(groups)).toEqual(["rslvr-frg-1"]);
    await deploy();
    expect(calls()).toEqual([]);
  });

  it("sends the same token again when AWS made nothing", async () => {
    const failure = () => awsError("InternalServiceErrorException", "No", 500);
    refusals.CreateFirewallRuleGroup = [failure(), failure()];
    await deploy();
    const tokens = fake.takeWrites().map(([, input]) => input.CreatorRequestId);
    expect(tokens).toHaveLength(3);
    expect(new Set(tokens).size).toBe(1);
  });

  it("names the token when no answer arrives", async () => {
    const failure = () => awsError("InternalServiceErrorException", "No", 500);
    refusals.CreateFirewallRuleGroup = Array.from({ length: 9 }, failure);
    await expect(deploy()).rejects.toThrow(/Its CreatorRequestId is [\w-]{36}/);
  });

  it("keeps a group with rules of someone else", async () => {
    await deploy();
    calls();
    rules = [{ FirewallRuleGroupId: "rslvr-frg-1", Name: "theirs" }];
    await expect(fake.destroy()).rejects.toThrow("theirs");
    expect(calls()).toEqual([]);
    rules = [];
    refusals.DeleteFirewallRuleGroup = [conflict()];
    await expect(fake.destroy()).rejects.toThrow("Remove its associations");
    await fake.destroy();
    expect(groups).toEqual({});
  });
});

describe("Route53ResolverFirewallDomainList", () => {
  type Config = Route53ResolverFirewallDomainListCreateParams;
  const deploy = (config: Partial<Config> = {}) =>
    fake.deploy(() => {
      new Route53ResolverFirewallDomainList("list", {
        config: { Name: "blocked", ...config },
      });
    });
  const many = (name: string, length: number) =>
    Array.from({ length }, (_, index) => `${name}${index}.example`);

  it("fills the list, and reads it in the form of config", async () => {
    await deploy({ Domains: ["B.example.", "*.a.example"] });
    expect(calls()).toEqual([
      "CreateFirewallDomainList",
      "UpdateFirewallDomains",
    ]);
    await deploy({ Domains: ["B.example.", "*.a.example"] });
    expect(calls()).toEqual([]);
    only(lists).domains.push("theirs.example");
    await deploy({ Domains: ["B.example.", "*.a.example"] });
    expect(fake.takeWrites()).toEqual([
      [
        "UpdateFirewallDomains",
        {
          FirewallDomainListId: "rslvr-fdl-1",
          Operation: "REMOVE",
          Domains: ["theirs.example."],
        },
      ],
    ]);
  });

  it("adds in batches before it removes, and waits between them", async () => {
    await deploy({ Domains: many("old", 2) });
    fake.takeWrites();
    // Each batch leaves the list in the state UPDATING for a read.
    busy = ["COMPLETE", "COMPLETE", "UPDATING"];
    await deploy({ Domains: many("new", 2_500) });
    expect(
      fake
        .takeWrites()
        .map(([, { Operation, Domains }]) => [Operation, Domains.length]),
    ).toEqual([
      ["ADD", 1_000],
      ["ADD", 1_000],
      ["ADD", 500],
      ["REMOVE", 2],
    ]);
    expect(only(lists).domains.toSorted()).toEqual(
      many("new", 2_500).toSorted(),
    );
  });

  it("waits for another change, and finishes a failed create", async () => {
    refusals.UpdateFirewallDomains = [
      conflict(),
      awsError("LimitExceededException"),
    ];
    await expect(deploy({ Domains: ["a.example"] })).rejects.toThrow(
      "deploy again to finish it",
    );
    expect(Object.keys(lists)).toHaveLength(1);
    await deploy({ Domains: ["a.example"] });
    expect(Object.keys(lists)).toHaveLength(1);
    expect(only(lists).domains).toEqual(["a.example"]);
  });

  it("leaves domains alone that config doesn't name", async () => {
    await deploy();
    only(lists).domains = ["imported.example"];
    await deploy({ Tags: { team: "dns" } });
    expect(calls()).toEqual(["CreateFirewallDomainList", "TagResource"]);
    expect(only(lists).domains).toEqual(["imported.example"]);
    const { deletes } = Route53ResolverFirewallDomainList as any;
    expect(deletes({ Name: "blocked" })).toMatch("domains");
    expect(deletes({ Name: "blocked", Domains: [] })).toBe(false);
  });

  it("refuses a domain twice, and explains a list in use", async () => {
    await expect(
      deploy({ Domains: ["a.example", "A.example."] }),
    ).rejects.toThrow("each domain once");
    await deploy();
    refusals.DeleteFirewallDomainList = [conflict()];
    await expect(fake.destroy()).rejects.toThrow("Delete the rules");
    busy = ["UPDATING"];
    await fake.destroy();
    expect(lists).toEqual({});
  });
});

describe("Route53ResolverFirewallRuleGroupAssociation", () => {
  type Config = Route53ResolverFirewallRuleGroupAssociationCreateParams;
  const config: Config = {
    FirewallRuleGroupId: "rslvr-frg-1",
    VpcId: vpc,
    Priority: 101,
    Name: "shop",
  };
  const deploy = (changes: Partial<Config> = {}) =>
    fake.deploy(() => {
      new Route53ResolverFirewallRuleGroupAssociation("association", {
        config: { ...config, ...changes },
      });
    });
  const sent = () => fake.takeWrites().map(([, input]) => input);

  it("keeps the protection that config leaves out", async () => {
    await deploy();
    fake.takeWrites();
    await deploy({ Priority: 200 });
    expect(sent()).toEqual([
      {
        FirewallRuleGroupAssociationId: "rslvr-frgassoc-1",
        Priority: 200,
        Name: "shop",
      },
    ]);
    only(associations).MutationProtection = "ENABLED";
    await deploy({ Priority: 200 });
    expect(sent()).toEqual([]);
    await expect(deploy({ Priority: 300 })).rejects.toThrow(
      'set MutationProtection to "DISABLED"',
    );
    await expect(fake.destroy()).rejects.toThrow("has MutationProtection");
    expect(sent()).toEqual([]);
  });

  it("turns the protection off before another change", async () => {
    await deploy({ MutationProtection: "ENABLED" });
    fake.takeWrites();
    await expect(
      deploy({ MutationProtection: "ENABLED", Name: "other" }),
    ).rejects.toThrow("refuses another Name");
    await expect(deploy()).rejects.toThrow("instead of removing it");
    expect(sent()).toEqual([]);
    await deploy({ MutationProtection: "DISABLED", Name: "other" });
    expect(sent()).toEqual([
      expect.objectContaining({ MutationProtection: "DISABLED" }),
      expect.objectContaining({ Name: "other", Priority: 101 }),
    ]);
    busy = ["COMPLETE", "COMPLETE", "UPDATING"];
    await deploy({ MutationProtection: "ENABLED", Name: "other" });
    expect(sent()).toHaveLength(1);
    await deploy({ MutationProtection: "DISABLED", Name: "other" });
    await fake.destroy();
    expect(associations).toEqual({});
  });

  it("never takes over an association, but finds its own", async () => {
    associations.theirs = { ...config, Id: "theirs" };
    await expect(deploy()).rejects.toThrow("already uses the rule group");
    await fake.destroy();
    expect(Object.keys(associations)).toEqual(["theirs"]);
    associations = {};
    fake.takeWrites();
    lost.AssociateFirewallRuleGroup = 1;
    await deploy();
    expect(calls()).toEqual(["AssociateFirewallRuleGroup"]);
  });
});

describe("Route53ResolverFirewallRule", () => {
  type Config = Route53ResolverFirewallRuleCreateParams;
  const block: Config = {
    FirewallRuleGroupId: "rslvr-frg-1",
    FirewallDomainListId: "rslvr-fdl-1",
    Priority: 1,
    Action: "BLOCK",
    BlockResponse: "NXDOMAIN",
    Name: "blocked",
  };
  const override = {
    BlockResponse: "OVERRIDE",
    BlockOverrideDomain: "Stop.example",
    BlockOverrideDnsType: "CNAME",
    BlockOverrideTtl: 60,
  } as const;
  const declare = (id: string, config: Config) =>
    new Route53ResolverFirewallRule(id, { config });
  const deploy = (config: Config) =>
    fake.deploy(() => void declare("rule", config));
  const { FirewallDomainListId: _, BlockResponse: __, ...base } = block;
  const allowlist: Config = {
    ...base,
    Action: "ALLOW",
    FirewallRuleType: { AutoAllowlist: { InitialDataTimeframeHours: 24 } },
  };

  it("finds a rule for a domain list, which has no ID", async () => {
    await deploy(block);
    expect(await output()).toMatchObject({ MatchId: "rslvr-fdl-1" });
    rules[0]!.FirewallDomainRedirectionAction = "TRUST_REDIRECTION_DOMAIN";
    fake.takeWrites();
    await deploy({ ...block, ...override });
    // The update sends back what someone set outside deploy.
    expect(fake.takeWrites()[0]![1]).toEqual({
      FirewallRuleGroupId: "rslvr-frg-1",
      FirewallDomainListId: "rslvr-fdl-1",
      FirewallDomainRedirectionAction: "TRUST_REDIRECTION_DOMAIN",
      Priority: 1,
      Action: "BLOCK",
      Name: "blocked",
      ...override,
    });
    rules[0]!.BlockOverrideDomain = "stop.example.";
    await deploy({ ...block, ...override });
    expect(calls()).toEqual([]);
    await deploy({
      ...base,
      FirewallDomainListId: "rslvr-fdl-1",
      Action: "ALLOW",
    });
    expect(rules[0]!.BlockResponse).toBeUndefined();
    await fake.destroy();
    expect(rules).toEqual([]);
  });

  it("keeps rules of one list apart by their query type", async () => {
    const both = () =>
      fake.deploy(() => {
        declare("a", { ...block, Qtype: "AAAA" });
        declare("b", { ...block, Priority: 2, Name: "all" });
      });
    await both();
    expect(rules).toHaveLength(2);
    fake.takeWrites();
    await both();
    expect(calls()).toEqual([]);
    await deploy({ ...block, Priority: 3, Qtype: "TYPE65" });
    expect(rules).toEqual([expect.objectContaining({ Qtype: "TYPE65" })]);
    await expect(deploy({ ...block, Qtype: "TYPE28" })).rejects.toThrow(
      "AAAA in place of TYPE28",
    );
  });

  it("uses the ID that AWS gives to an Advanced rule", async () => {
    const config: Config = {
      ...block,
      FirewallDomainListId: undefined,
      DnsThreatProtection: "DGA",
      ConfidenceThreshold: "HIGH",
    };
    await deploy(config);
    await deploy({ ...config, ConfidenceThreshold: "LOW" });
    expect(fake.takeWrites()[1]).toEqual([
      "UpdateFirewallRule",
      expect.objectContaining({
        FirewallThreatProtectionId: "threat-1",
        ConfidenceThreshold: "LOW",
      }),
    ]);
    await fake.destroy();
    expect(rules).toEqual([]);
  });

  it("doesn't wait for days until an AutoAllowlist is ready", async () => {
    busy = Array(9).fill("CREATING");
    await deploy(allowlist);
    expect(await output()).toMatchObject({
      AutoAllowlistFirewallDomainListId: "rslvr-fdl-auto",
    });
    await expect(deploy({ ...allowlist, Priority: 2 })).rejects.toThrow(
      "can take days",
    );
    busy = [];
    fake.takeWrites();
    await deploy({ ...allowlist, Priority: 2 });
    expect(fake.takeWrites()[0]![1]).not.toHaveProperty("FirewallRuleType");
    const { deletes } = Route53ResolverFirewallRule as any;
    expect(deletes(allowlist)).toMatch("domains");
    expect(deletes(block)).toBe(false);
  });

  it("waits for a rule, and reports one that failed", async () => {
    busy = ["COMPLETE", "CREATING", "CREATING"];
    await deploy(block);
    rules[0]!.Status = "CREATION_FAILED";
    rules[0]!.StatusMessage = "No subscription.";
    await expect(deploy(block)).rejects.toThrow("No subscription.");
  });

  it("never takes over a rule, but finds its own", async () => {
    rules = [{ ...block, Name: "theirs" }];
    await expect(deploy(block)).rejects.toThrow("already has the rule theirs");
    await fake.destroy();
    expect(rules).toHaveLength(1);
    rules = [];
    lost.CreateFirewallRule = 1;
    await deploy(block);
    expect(rules).toHaveLength(1);
  });

  it.each<[Partial<Config>, string]>([
    [{ FirewallDomainListId: undefined }, "needs either"],
    [{ DnsThreatProtection: "DGA" }, "needs either"],
    [{ ConfidenceThreshold: "LOW" }, "together"],
    [{ BlockResponse: undefined }, "BlockResponse is needed"],
    [{ Action: "ALERT" }, "BlockResponse is only for"],
    [{ BlockResponse: "OVERRIDE" }, "BlockOverrideDomain is needed"],
    [{ BlockOverrideTtl: 1 }, "BlockOverrideTtl is only for"],
    [
      {
        FirewallDomainListId: undefined,
        FirewallRuleType: allowlist.FirewallRuleType,
      },
      "needs the Action ALLOW",
    ],
  ])("refuses %j", async (change, message) => {
    await expect(deploy({ ...block, ...change })).rejects.toThrow(message);
    expect(calls()).toEqual([]);
  });

  it("doesn't remove the setting for redirections", async () => {
    await deploy({
      ...block,
      FirewallDomainRedirectionAction: "TRUST_REDIRECTION_DOMAIN",
    });
    await expect(deploy(block)).rejects.toThrow("instead of removing it");
  });
});

describe.each([
  {
    name: "FirewallFailOpen",
    call: "UpdateFirewallConfig",
    Class: Route53ResolverFirewallConfig,
    param: "FirewallFailOpen",
    values: ["DISABLED", "ENABLED"],
    live: ["DISABLED", "ENABLED"],
    moving: undefined,
  },
  {
    name: "AutodefinedReverse",
    call: "UpdateResolverConfig",
    Class: Route53ResolverResolverConfig,
    param: "AutodefinedReverseFlag",
    values: ["ENABLE", "DISABLE"],
    live: ["ENABLED", "DISABLED"],
    moving: "DISABLING",
  },
  {
    name: "ValidationStatus",
    call: "UpdateResolverDnssecConfig",
    Class: Route53ResolverResolverDnssecConfig,
    param: "Validation",
    values: ["DISABLE", "ENABLE"],
    live: ["DISABLED", "ENABLED"],
    moving: "ENABLING",
  },
])("$call", ({ name, call, Class, param, values, live, moving }) => {
  const [unset, wanted] = values as [string, string];
  const deploy = (value = wanted) =>
    fake.deploy(() => {
      new (Class as any)("setting", {
        config: { ResourceId: vpc, [param]: value },
      });
    });
  const isUnset = () => expect([live[0], undefined]).toContain(settings[name]);

  it("sets the value, and brings back the default", async () => {
    if (moving) states[name] = [live[0]!, moving, moving];
    await deploy();
    expect(calls()).toEqual([call]);
    await deploy();
    expect(calls()).toEqual([]);
    await deploy(unset);
    await deploy(wanted);
    expect(calls()).toEqual([call, call]);
    await fake.destroy();
    expect(calls()).toEqual([call]);
    isUnset();
  });

  it("doesn't take over what someone else set", async () => {
    settings[name] = live[1];
    await expect(deploy()).rejects.toThrow("is already");
    await fake.destroy();
    expect(calls()).toEqual([]);
    expect(settings[name]).toBe(live[1]);
  });

  it("doesn't reset what someone else has changed", async () => {
    await deploy();
    calls();
    settings[name] = "USE_LOCAL_RESOURCE_SETTING";
    await fake.destroy();
    expect(calls()).toEqual([]);
    expect(settings[name]).toBe("USE_LOCAL_RESOURCE_SETTING");
  });

  it("writes nothing for the default", async () => {
    await deploy(unset);
    await fake.destroy();
    expect(calls()).toEqual([]);
  });

  it("knows its own value when the answer is lost", async () => {
    lost[call] = 1;
    await deploy();
    expect(calls()).toEqual([call]);
    await deploy();
    await fake.destroy();
    isUnset();
  });
});

describe.each([
  ["FirewallRuleGroupPolicy", "firewall-rule-group"],
  ["ResolverRulePolicy", "resolver-rule"],
  ["ResolverQueryLogConfigPolicy", "resolver-query-log-config"],
])("%s", (param, type) => {
  const Class = {
    FirewallRuleGroupPolicy: Route53ResolverFirewallRuleGroupPolicy,
    ResolverRulePolicy: Route53ResolverResolverRulePolicy,
    ResolverQueryLogConfigPolicy: Route53ResolverResolverQueryLogConfigPolicy,
  }[param] as any;
  const Arn = `${account}:${type}/x-1`;
  const document = (...actions: string[]) => ({
    Version: "2012-10-17",
    Statement: [
      {
        Effect: "Allow",
        Principal: { AWS: ["210987654321"] },
        Action: actions,
        Resource: [Arn],
      },
    ],
  });
  const deploy = (policy: object, arn = Arn) =>
    fake.deploy(() => {
      new Class("policy", { config: { Arn: arn, [param]: policy } });
    });
  const one = "route53resolver:GetOne";

  it("writes the policy, and compares it by its meaning", async () => {
    await deploy(document(one));
    policies[Arn] = policies[Arn]!.replace(`["${one}"]`, `"${one}"`);
    await deploy(document(one));
    expect(calls()).toEqual([`Put${param}`]);
    await deploy(document(one, "route53resolver:ListAll"));
    expect(calls()).toEqual([`Put${param}`]);
    expect(policies[Arn]).toContain("ListAll");
  });

  it("never overwrites a policy of someone else", async () => {
    policies[Arn] = JSON.stringify(document(one));
    await expect(deploy(document(one))).rejects.toThrow("already has a");
    await fake.destroy();
    expect(calls()).toEqual([]);
  });

  it("says that AWS can't delete it", async () => {
    await deploy(document(one));
    calls();
    await expect(fake.destroy()).rejects.toThrow("no call that deletes");
    expect(calls()).toEqual([]);
    policies = {};
    await fake.destroy();
  });

  it("refuses the ARN of something else", async () => {
    await expect(deploy(document(one), `${account}:other/x-1`)).rejects.toThrow(
      "Expected the ARN",
    );
  });
});

describe("Route53ResolverResolverEndpoint", () => {
  type Config = Route53ResolverResolverEndpointCreateParams;
  const config: Config = {
    Direction: "INBOUND",
    SecurityGroupIds: ["sg-1"],
    IpAddresses: [
      { SubnetId: "subnet-a" },
      { SubnetId: "subnet-b", Ip: "10.0.0.2" },
    ],
  };
  const deploy = (changes: Partial<Config> = {}) =>
    fake.deploy(() => {
      new Route53ResolverResolverEndpoint("endpoint", {
        config: { ...config, ...changes },
      });
    });
  const addresses = () => only(endpoints).addresses as Live[];
  const ips = () => addresses().map(({ Ip }) => Ip);

  it("accepts the addresses that AWS chose, in any order", async () => {
    busy = ["CREATING"];
    await deploy();
    expect(calls()).toEqual(["CreateResolverEndpoint"]);
    expect(await output()).toMatchObject({
      HostVPCId: vpc,
      AttachedIpAddresses: [{ Ip: "10.0.0.2" }, { SubnetId: "subnet-a" }],
    });
    await deploy();
    expect(calls()).toEqual([]);
  });

  it("adds an address before it removes one", async () => {
    await deploy();
    const [chosen] = ips();
    calls();
    busy = ["OPERATIONAL", "OPERATIONAL", "OPERATIONAL", "UPDATING"];
    await deploy({
      IpAddresses: [
        { SubnetId: "subnet-a", Ip: chosen },
        { SubnetId: "subnet-c", Ip: "10.0.0.3" },
      ],
      Tags: { team: "dns" },
    });
    expect(calls()).toEqual([
      "AssociateResolverEndpointIpAddress",
      "DisassociateResolverEndpointIpAddress",
      "TagResource",
    ]);
    expect(ips()).toEqual([chosen, "10.0.0.3"]);
  });

  it("removes nothing when a new address fails, and repairs it", async () => {
    await deploy();
    calls();
    const move = (Ip: string) => ({
      IpAddresses: [{ SubnetId: "subnet-a" }, { SubnetId: "subnet-b", Ip }],
    });
    await expect(deploy(move("10.0.0.66"))).rejects.toThrow("10.0.0.66");
    expect(calls()).toEqual(["AssociateResolverEndpointIpAddress"]);
    await deploy(move("10.0.0.4"));
    expect(calls()).toEqual([
      "DisassociateResolverEndpointIpAddress",
      "AssociateResolverEndpointIpAddress",
      "DisassociateResolverEndpointIpAddress",
    ]);
    expect(ips()).toContain("10.0.0.4");
    expect(ips()).toHaveLength(2);
  });

  it("keeps the settings that config leaves out", async () => {
    await deploy({ Name: "office" });
    Object.assign(only(endpoints), {
      Dns64Enabled: true,
      RniEnhancedMetricsEnabled: true,
      TargetNameServerMetricsEnabled: false,
      Protocols: ["Do53", "DoH"],
    });
    fake.takeWrites();
    await deploy({ Name: "home" });
    expect(fake.takeWrites()).toEqual([
      [
        "UpdateResolverEndpoint",
        {
          ResolverEndpointId: "rslvr-in-1",
          Name: "home",
          Dns64Enabled: true,
          RniEnhancedMetricsEnabled: true,
          Protocols: ["Do53", "DoH"],
        },
      ],
    ]);
    await deploy({ Name: "home", Protocols: ["DoH", "Do53"] });
    expect(calls()).toEqual(["UpdateResolverEndpoint"]);
    only(endpoints).Protocols.reverse();
    await deploy({ Name: "home", Protocols: ["DoH", "Do53"] });
    expect(calls()).toEqual([]);
    await expect(deploy()).rejects.toThrow("how an update removes Name");
  });

  it("gives the addresses an IPv6 address with the new type", async () => {
    await deploy({ ResolverEndpointType: "IPV4" });
    const kept = addresses()[1]!.IpId;
    fake.takeWrites();
    const dual: Partial<Config> = {
      ResolverEndpointType: "DUALSTACK",
      IpAddresses: [
        { SubnetId: "subnet-a" },
        { SubnetId: "subnet-b", Ip: "10.0.0.2", Ipv6: "2001:db8:0::2" },
      ],
    };
    await deploy(dual);
    expect(fake.takeWrites()).toEqual([
      [
        "UpdateResolverEndpoint",
        expect.objectContaining({
          UpdateIpAddresses: [{ IpId: kept, Ipv6: "2001:db8:0::2" }],
        }),
      ],
    ]);
    addresses()[1]!.Ipv6 = "2001:db8::2";
    await deploy(dual);
    expect(calls()).toEqual([]);
    dual.IpAddresses![1]!.Ipv6 = "2001:db8::3";
    await expect(deploy(dual)).rejects.toThrow("already uses 10.0.0.2");
    expect(calls()).toEqual([]);
    await expect(deploy({ ResolverEndpointType: "IPV6" })).rejects.toThrow(
      "only between IPV4 and DUALSTACK",
    );
  });

  it("reports an endpoint that needs action", async () => {
    await deploy();
    only(endpoints).Status = "ACTION_NEEDED";
    addresses()[0]!.Status = "FAILED_RESOURCE_GONE";
    await expect(deploy()).rejects.toThrow(
      /ACTION_NEEDED .* in subnet-a is FAILED_RESOURCE_GONE/,
    );
  });

  it("doesn't switch to another protocol at once", async () => {
    await deploy({ Protocols: ["Do53"] });
    await expect(deploy({ Protocols: ["DoH"] })).rejects.toThrow(
      "Deploy both first",
    );
    await deploy({ Protocols: ["Do53", "DoH"] });
    await deploy({ Protocols: ["DoH"] });
    expect(only(endpoints).Protocols).toEqual(["DoH"]);
  });

  it("compares with the live protocols if the code had none", async () => {
    await deploy();
    calls();
    await expect(deploy({ Name: "a", Protocols: ["DoH"] })).rejects.toThrow(
      "This would end Do53",
    );
    expect(calls()).toEqual([]);
    await deploy({ Protocols: ["Do53", "DoH"] });
    // Someone ends DoH outside deploy, so the clients are back on Do53.
    only(endpoints).Protocols = ["Do53"];
    calls();
    await expect(deploy({ Protocols: ["DoH"] })).rejects.toThrow(
      "This would end Do53",
    );
    expect(calls()).toEqual([]);
  });

  it("accepts protocols that someone has already changed", async () => {
    await deploy();
    only(endpoints).Protocols = ["DoH"];
    await deploy({ Protocols: ["DoH"] });
    expect(only(endpoints).Protocols).toEqual(["DoH"]);
  });

  it("compares with the live type if the code had none", async () => {
    await deploy();
    only(endpoints).ResolverEndpointType = "IPV4";
    calls();
    await expect(deploy({ ResolverEndpointType: "IPV6" })).rejects.toThrow(
      "only between IPV4 and DUALSTACK",
    );
    expect(calls()).toEqual([]);
  });

  it("adds no extra address when an answer is lost", async () => {
    await deploy({ Name: "office" });
    calls();
    lost.AssociateResolverEndpointIpAddress = 1;
    await deploy({
      Name: "home",
      IpAddresses: [
        ...config.IpAddresses,
        { SubnetId: "subnet-c" },
        { SubnetId: "subnet-c" },
      ],
      Tags: { team: "dns" },
    });
    expect(calls()).toEqual([
      "UpdateResolverEndpoint",
      "AssociateResolverEndpointIpAddress",
      "AssociateResolverEndpointIpAddress",
      "TagResource",
    ]);
    expect(addresses()).toHaveLength(4);
  });

  it("adds an address again if AWS didn't add it", async () => {
    await deploy({ Name: "office" });
    refusals.AssociateResolverEndpointIpAddress = [
      awsError("InternalServiceErrorException", "No answer", 500),
    ];
    await deploy({
      Name: "home",
      IpAddresses: [...config.IpAddresses, { SubnetId: "subnet-c" }],
    });
    expect(addresses()).toHaveLength(3);
  });

  it("goes on when the answer to a removal is lost", async () => {
    await deploy({
      IpAddresses: [...config.IpAddresses, { SubnetId: "subnet-c" }],
    });
    addresses()[2]!.Status = "FAILED_CREATION";
    calls();
    lost.DisassociateResolverEndpointIpAddress = 1;
    await deploy({ Name: "home" });
    expect(calls()).toEqual([
      "DisassociateResolverEndpointIpAddress",
      "UpdateResolverEndpoint",
    ]);
    expect(only(endpoints).Name).toBe("home");
    expect(addresses()).toHaveLength(2);
    // The removal is now a later step, after an address was added.
    lost.DisassociateResolverEndpointIpAddress = 1;
    await deploy({
      Name: "home",
      IpAddresses: [
        { SubnetId: "subnet-a" },
        { SubnetId: "subnet-b", Ip: "10.0.0.5" },
      ],
    });
    expect(calls()).toEqual([
      "AssociateResolverEndpointIpAddress",
      "DisassociateResolverEndpointIpAddress",
    ]);
    expect(ips()).toContain("10.0.0.5");
    expect(addresses()).toHaveLength(2);
  });

  it("finds its own endpoint when the answer is lost", async () => {
    lost.CreateResolverEndpoint = 1;
    await deploy();
    expect(Object.keys(endpoints)).toHaveLength(1);
    expect(calls()).toEqual(["CreateResolverEndpoint"]);
    refusals.DeleteResolverEndpoint = [awsError("InvalidRequestException")];
    await expect(fake.destroy()).rejects.toThrow("Delete the Resolver rules");
    await fake.destroy();
    expect(endpoints).toEqual({});
  });

  it.each<[Partial<Config>, string]>([
    [{ PreferredInstanceType: "m5.large" }, "together"],
    [{ Ipv6InternetAccessEnabled: true }, "only for"],
    [{ Direction: "OUTBOUND", Dns64Enabled: true }, "only for"],
    [{ Direction: "OUTBOUND", Protocols: ["DoH-FIPS"] }, "can't use"],
    [{ Protocols: ["DoH", "DoH-FIPS"] }, "but not both"],
    [{ IpAddresses: [{ SubnetId: "subnet-a" }] }, "at least 2"],
  ])("refuses %j", async (change, message) => {
    await expect(deploy(change)).rejects.toThrow(message);
    expect(calls()).toEqual([]);
  });
});
