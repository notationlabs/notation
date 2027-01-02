import { afterEach, beforeEach, describe, expect, it } from "vitest";
import * as v from "valibot";
import {
  credentialMarker,
  deferredOutputRef,
  onEvaluationEnd,
  resource,
  ResourceDeletionRefusedError,
  ResourceOperationPendingError,
  type ResourceOperationContext,
} from "@notation/resource";
import { WAFV2WebACL, WAFV2WebACLAssociation } from "src/resources/wafv2";
import { fakeDeploys, refusal } from "./fake-deploy";

const Id = "11111111-2222-3333-4444-555555555555";
const aclArn = (name: string) =>
  `arn:aws:wafv2:us-east-1:123456789012:regional/webacl/${name}/${Id}`;
const balancer =
  "arn:aws:elasticloadbalancing:us-east-1:123456789012:loadbalancer/app/shop/1";

let acls: Map<string, { settings: any; lock: number; tags: Map<string, any> }>;
let associations: Map<string, string>;
let refuse: { call: string; code: string; times: number } | undefined;
let fake: ReturnType<typeof fakeDeploys>;

/** A source of a credential, which can also take one. */
const Secret = resource<{
  Key: { Name: string };
  CreateParams: { Name: string; Note?: string };
  UpdateParams: { Note?: string };
  ReadResult: {};
}>({ type: "test/fake/secret", deletes: false, provider: "test" })
  .defineSchema({
    Name: {
      propertyType: "param",
      presence: "required",
      immutable: true,
      primaryKey: true,
      value: v.string(),
    },
    Note: { propertyType: "param", presence: "optional", value: v.string() },
    Value: { propertyType: "credential", value: v.string() },
  })
  .defineOperations({
    create: async () => ({ Value: "hunter2" }),
    update: async () => undefined,
    delete: async () => undefined,
  });

const refuseOnce = (call: string) => {
  if (refuse?.call === call && refuse.times-- > 0) throw refusal(refuse.code);
};
const find = (name: string) => {
  const found = acls.get(name);
  if (!found) throw refusal("WAFNonexistentItemException");
  return found;
};
const byArn = (arn: string) => find(arn.split("/").at(-2)!);
const locked = (input: { Name: string; LockToken: string }) => {
  const found = find(input.Name);
  if (input.LockToken !== `lock-${found.lock}`) {
    throw refusal("WAFOptimisticLockException");
  }
  return found;
};

const answers: Record<string, (input: any) => unknown> = {
  CreateWebACL({ Name, Scope, Tags = [], ...settings }) {
    if (acls.has(Name)) throw refusal("WAFDuplicateItemException");
    acls.set(Name, {
      settings,
      lock: 1,
      tags: new Map(Tags.map(({ Key, Value }: any) => [Key, Value])),
    });
    return { Summary: { Id, Name, ARN: aclArn(Name), LockToken: "lock-1" } };
  },
  GetWebACL({ Name }) {
    const { settings, lock } = find(Name);
    return {
      LockToken: `lock-${lock}`,
      WebACL: {
        ...settings,
        // AWS WAF fills in this setting when a request leaves it out.
        CaptchaConfig: settings.CaptchaConfig ?? {
          ImmunityTimeProperty: { ImmunityTime: 300 },
        },
        Id,
        Name,
        ARN: aclArn(Name),
        Capacity: 10,
      },
    };
  },
  UpdateWebACL(input) {
    refuseOnce("UpdateWebACL");
    const { Id: _id, Name: _name, Scope, LockToken, ...settings } = input;
    const found = locked(input);
    found.settings = settings;
    found.lock++;
  },
  DeleteWebACL(input) {
    locked(input);
    refuseOnce("DeleteWebACL");
    if ([...associations.values()].includes(aclArn(input.Name))) {
      throw refusal("WAFAssociatedItemException");
    }
    acls.delete(input.Name);
  },
  ListTagsForResource: ({ ResourceARN }) => ({
    TagInfoForResource: {
      ResourceARN,
      TagList: [...byArn(ResourceARN).tags].map(([Key, Value]) => ({
        Key,
        Value,
      })),
    },
  }),
  TagResource({ ResourceARN, Tags }) {
    for (const { Key, Value } of Tags) {
      byArn(ResourceARN).tags.set(Key, Value);
    }
  },
  UntagResource({ ResourceARN, TagKeys }) {
    for (const key of TagKeys) byArn(ResourceARN).tags.delete(key);
  },
  AssociateWebACL({ ResourceArn, WebACLArn }) {
    refuseOnce("AssociateWebACL");
    byArn(WebACLArn);
    associations.set(ResourceArn, WebACLArn);
  },
  GetWebACLForResource({ ResourceArn }) {
    const ARN = associations.get(ResourceArn);
    return ARN ? { WebACL: { ARN } } : {};
  },
  DisassociateWebACL({ ResourceArn }) {
    associations.delete(ResourceArn);
  },
};

beforeEach(() => {
  acls = new Map();
  associations = new Map();
  refuse = undefined;
  fake = fakeDeploys("wafv2", "WAFV2Client", answers, [
    WAFV2WebACL,
    WAFV2WebACLAssociation,
    Secret,
  ]);
});
afterEach(() => fake.close());

const pending = async (operation: Promise<unknown>) => {
  const error = await operation.then(
    () => undefined,
    (error) => error,
  );
  expect(ResourceOperationPendingError.is(error), String(error)).toBe(true);
  return error.callbackContext as ResourceOperationContext;
};

type Config = NonNullable<
  ConstructorParameters<typeof WAFV2WebACL>[1]
>["config"];

const visibility = (MetricName: string) => ({
  SampledRequestsEnabled: true,
  CloudWatchMetricsEnabled: true,
  MetricName,
});
const transform = [{ Priority: 0, Type: "NONE" as const }];
const config = {
  Name: "shop",
  Scope: "REGIONAL",
  DefaultAction: { Allow: {} },
  VisibilityConfig: visibility("shop"),
  Rules: [
    {
      Name: "rate",
      Priority: 2,
      Action: { Block: {} },
      VisibilityConfig: visibility("rate"),
      Statement: {
        RateBasedStatement: {
          Limit: 1_000,
          EvaluationWindowSec: 300,
          AggregateKeyType: "IP",
          ScopeDownStatement: {
            NotStatement: {
              Statement: {
                ByteMatchStatement: {
                  SearchString: "/héalth",
                  PositionalConstraint: "STARTS_WITH",
                  FieldToMatch: { UriPath: {} },
                  TextTransformations: transform,
                },
              },
            },
          },
        },
      },
    },
    {
      Name: "common",
      Priority: 1,
      OverrideAction: { None: {} },
      VisibilityConfig: visibility("common"),
      Statement: {
        ManagedRuleGroupStatement: {
          VendorName: "AWS",
          Name: "AWSManagedRulesCommonRuleSet",
        },
      },
    },
  ],
  Tags: { team: "shop" },
} satisfies Config;

type Rule = NonNullable<Config["Rules"]>;
const byteMatch = (FieldToMatch: object, SearchString: any = "x"): Rule =>
  [
    {
      ...config.Rules[0],
      Statement: {
        ByteMatchStatement: {
          SearchString,
          PositionalConstraint: "EXACTLY",
          FieldToMatch,
          TextTransformations: transform,
        },
      },
    },
  ] as never;

const deploy = (changes: Partial<Config> = {}) =>
  fake.deploy(() => {
    new WAFV2WebACL("shop", { config: { ...config, ...changes } });
  });
const key = { Id, Name: "shop", Scope: "REGIONAL" as const };
const acl = () => new WAFV2WebACL("shop", { config });

describe("WAFV2WebACL", () => {
  it("sends text as bytes, and then sees no difference", async () => {
    await deploy();
    expect(fake.calls()).toEqual(["CreateWebACL"]);
    const [, input] = fake.writes[0]!;
    const statement = input.Rules[0].Statement.RateBasedStatement;
    expect(
      Buffer.from(
        statement.ScopeDownStatement.NotStatement.Statement.ByteMatchStatement
          .SearchString,
      ).toString(),
    ).toBe("/héalth");
    expect(input).not.toHaveProperty("Description", "");

    // AWS WAF can return the rules in another order.
    acls.get("shop")!.settings.Rules.reverse();
    fake.writes.length = 0;
    await deploy();
    expect(fake.calls()).toEqual([]);
  });

  it("repairs drift, and keeps the settings that it doesn't manage", async () => {
    await deploy();
    const live = acls.get("shop")!.settings;
    live.Rules[0].Action = { Count: {} };
    live.DataProtectionConfig = { DataProtections: [] };
    live.MonetizationConfig = { CurrencyMode: "TEST" };
    fake.writes.length = 0;
    await deploy();
    expect(fake.writes).toEqual([
      [
        "UpdateWebACL",
        expect.objectContaining({
          ...key,
          LockToken: "lock-1",
          Rules: [
            expect.objectContaining({ Name: "rate", Action: { Block: {} } }),
            expect.objectContaining({ Name: "common" }),
          ],
          DataProtectionConfig: { DataProtections: [] },
          MonetizationConfig: { CurrencyMode: "TEST" },
          CaptchaConfig: { ImmunityTimeProperty: { ImmunityTime: 300 } },
        }),
      ],
    ]);
  });

  it("sees a member that someone added to a rule", async () => {
    await deploy();
    acls.get(
      "shop",
    )!.settings.Rules[1].Statement.ManagedRuleGroupStatement.ScopeDownStatement =
      { GeoMatchStatement: { CountryCodes: ["GB"] } };
    fake.writes.length = 0;
    await deploy();
    expect(fake.calls()).toEqual(["UpdateWebACL"]);
    expect(
      fake.writes[0]![1].Rules[1].Statement.ManagedRuleGroupStatement,
    ).not.toHaveProperty("ScopeDownStatement");
  });

  it("gives a setting back to AWS when it leaves config", async () => {
    const CaptchaConfig = { ImmunityTimeProperty: { ImmunityTime: 60 } };
    await deploy({ CaptchaConfig });
    fake.writes.length = 0;
    await deploy();
    expect(fake.calls()).toEqual(["UpdateWebACL"]);
    expect(fake.writes[0]![1].CaptchaConfig).toBeUndefined();
    fake.writes.length = 0;
    await deploy();
    expect(fake.calls()).toEqual([]);
  });

  it("reads again when someone else changes the web ACL in between", async () => {
    await deploy();
    refuse = {
      call: "UpdateWebACL",
      code: "WAFOptimisticLockException",
      times: 1,
    };
    const update = () =>
      acl().update!(
        key,
        { Description: "new" } as never,
        {
          ...config,
          Description: "new",
        } as never,
        {} as never,
      );
    await pending(update());
    await update();
    expect(acls.get("shop")!.settings.Description).toBe("new");
  });

  it("doesn't take over a web ACL with the same name", async () => {
    acls.set("shop", { settings: {}, lock: 1, tags: new Map() });
    await expect(deploy()).rejects.toThrow("already exists");
    expect(fake.calls()).toEqual(["CreateWebACL"]);
    expect(await fake.record("shop")).toBeUndefined();
  });

  it("asks before it replaces the web ACL for a new name", async () => {
    await deploy();
    fake.writes.length = 0;
    await expect(deploy({ Name: "other" })).rejects.toThrow(
      "This run would delete data",
    );
    expect(fake.calls()).toEqual([]);
  });

  it("waits for a while, and then keeps a web ACL that is in use", async () => {
    await deploy();
    associations.set(balancer, aclArn("shop"));
    let context: ResourceOperationContext | undefined;
    for (let attempt = 0; attempt < 8; attempt++) {
      context = await pending(acl().delete(key, {} as never, context));
    }
    const error = await acl()
      .delete(key, {} as never, context)
      .catch((error) => error);
    expect(ResourceDeletionRefusedError.is(error)).toBe(true);
    expect(acls.size).toBe(1);

    associations.clear();
    await fake.destroy();
    expect(acls.size).toBe(0);
    await acl().delete(key, {} as never);
  });

  describe("secrets", () => {
    const valuesOfClients = [
      { SingleQueryArgument: { Name: "api_key" } },
      { AllQueryArguments: {} },
      { QueryString: {} },
      { Body: { OversizeHandling: "MATCH" } },
      {
        JsonBody: {
          MatchPattern: { All: {} },
          MatchScope: "VALUE",
          OversizeHandling: "MATCH",
        },
      },
    ];

    it.each([
      { SingleHeader: { Name: "X-Origin-Verify" } },
      {
        Cookies: {
          MatchPattern: { All: {} },
          MatchScope: "VALUE",
          OversizeHandling: "MATCH",
        },
      },
      {
        Headers: {
          MatchPattern: { All: {} },
          MatchScope: "VALUE",
          OversizeHandling: "MATCH",
        },
      },
      ...valuesOfClients,
    ])("refuses a text for %j", async (field) => {
      await expect(
        deploy({ Rules: byteMatch(field, "hunter2") }),
      ).rejects.toThrow("holds no secret");
      expect(fake.calls()).toEqual([]);
    });

    it.each([
      { SingleHeader: { Name: "Host" } },
      { Method: {} },
      { UriPath: {} },
    ])("accepts a text for %j, and then sees no difference", async (field) => {
      const Rules = byteMatch(field);
      await deploy({ Rules });
      expect(fake.calls()).toEqual(["CreateWebACL"]);
      fake.writes.length = 0;
      await deploy({ Rules });
      expect(fake.calls()).toEqual([]);
    });

    it.each([
      { SingleHeader: { Name: "X-Origin-Verify" } },
      ...valuesOfClients,
      // A part that AWS WAF might add later.
      { SomethingNew: {} },
    ])("never reads a text that someone else added for %j", async (field) => {
      await deploy();
      acls.get("shop")!.settings.Rules = byteMatch(
        field,
        Buffer.from("hunter2"),
      );
      for (const params of [config, undefined]) {
        const read = await acl().read!(key, undefined, params as never);
        expect(JSON.stringify(read)).not.toContain("hunter2");
        expect(JSON.stringify(read)).toContain("[undeclared]");
      }
      await deploy();
      expect(JSON.stringify(await fake.record("shop"))).not.toContain(
        "hunter2",
      );
      expect(fake.reported()).not.toContain("hunter2");
      expect(acls.get("shop")!.settings.Rules).toHaveLength(2);
    });

    it("never reads a header that someone else makes AWS WAF add", async () => {
      await deploy();
      const live = acls.get("shop")!.settings;
      live.DefaultAction = {
        Allow: {
          CustomRequestHandling: {
            InsertHeaders: [{ Name: "a", Value: "hunter2" }],
          },
        },
      };
      for (const params of [config, undefined]) {
        const read = await acl().read!(key, undefined, params as never);
        expect(JSON.stringify(read)).not.toContain("hunter2");
        expect(JSON.stringify(read)).toContain("[undeclared]");
      }
    });

    it("never returns the value of a credential", async () => {
      await deploy();
      const marker = credentialMarker("secret", "Value", "v1");
      const params = {
        ...config,
        Rules: byteMatch({ UriPath: {} }, marker),
      } as never;
      acls.get("shop")!.settings.Rules = byteMatch(
        { UriPath: {} },
        Buffer.from("hunter2"),
      );
      const read = await acl().read!(key, undefined, params);
      expect(JSON.stringify(read)).not.toContain("hunter2");
    });

    const source = () => new Secret("secret", { config: { Name: "secret" } });
    it.each([
      [
        "a rule",
        () => ({
          Rules: byteMatch({ UriPath: {} }, source().credentials.Value),
        }),
      ],
      ["another setting", () => ({ Description: source().credentials.Value })],
      [
        "a param of another resource",
        () => {
          const copy = new Secret("copy", {
            config: { Name: "copy", Note: source().credentials.Value as any },
          });
          return { Description: copy.outputRef("Note") };
        },
      ],
      [
        "a param of a resource that is built after the modules load",
        () => {
          let late: InstanceType<typeof Secret>;
          onEvaluationEnd(() => {
            late = new Secret("late", {
              config: { Name: "late", Note: source().credentials.Value as any },
            });
          });
          return {
            Description: deferredOutputRef({
              resourceId: Secret.resourceId("late"),
              key: "Note",
              resolve: () => late,
            }),
          };
        },
      ],
    ])(
      "refuses a credential in %s before the first create",
      async (_name, changes) => {
        await expect(
          fake.deploy(() => {
            new WAFV2WebACL("shop", {
              config: { ...config, ...changes() } as any,
            });
          }),
        ).rejects.toThrow("can't take a credential");
        expect(fake.calls()).toEqual([]);
        expect(await fake.record("shop")).toBeUndefined();
      },
    );
  });

  it.each([
    ["two kinds of statement", { GeoMatchStatement: { CountryCodes: ["GB"] } }],
    ["a misspelled member", { ByteMatchStatment: {} }],
  ])("refuses a rule with %s", async (_name, extra) => {
    const [rule] = byteMatch({ UriPath: {} }) as any[];
    Object.assign(rule.Statement, extra);
    await expect(deploy({ Rules: [rule] })).rejects.toThrow("Rules");
    expect(fake.calls()).toEqual([]);
  });

  it("refuses an Action for a rule group", async () => {
    const { OverrideAction, ...group } = config.Rules[1];
    await expect(
      deploy({ Rules: [{ ...group, Action: { Block: {} } }] }),
    ).rejects.toThrow("Expected OverrideAction for a rule group");
  });
});

describe("WAFV2WebACLAssociation", () => {
  const protect = (WebACLArn?: string) =>
    fake.deploy(() => {
      const shop = new WAFV2WebACL("shop", { config });
      new WAFV2WebACLAssociation("balancer", {
        config: {
          ResourceArn: balancer,
          WebACLArn: WebACLArn ?? shop.outputRef("ARN"),
        },
      });
    });
  const association = new WAFV2WebACLAssociation("balancer", {
    config: { ResourceArn: balancer, WebACLArn: aclArn("shop") },
  });
  const params = { ResourceArn: balancer, WebACLArn: aclArn("shop") };

  it("protects a resource, and is removed before the web ACL", async () => {
    await protect();
    expect(associations.get(balancer)).toBe(aclArn("shop"));
    fake.writes.length = 0;
    await protect();
    expect(fake.calls()).toEqual([]);
    await fake.destroy();
    expect(fake.calls()).toEqual(["DisassociateWebACL", "DeleteWebACL"]);
  });

  it.each([
    ["another web ACL", "other", "Another web ACL"],
    ["the same web ACL", "shop", "already protects"],
  ])("doesn't take over %s", async (_name, name, message) => {
    associations.set(balancer, aclArn(name));
    await expect(protect()).rejects.toThrow(message);
    expect(fake.calls()).toEqual(["CreateWebACL"]);
    expect(await fake.record("balancer")).toBeUndefined();
    expect(associations.get(balancer)).toBe(aclArn(name));
  });

  it("neither replaces nor removes the web ACL that someone else set", async () => {
    await protect();
    associations.set(balancer, aclArn("other"));
    fake.writes.length = 0;
    await expect(protect()).rejects.toThrow("Another web ACL");
    await fake.destroy();
    expect(fake.calls()).toEqual(["DeleteWebACL"]);
    expect(associations.get(balancer)).toBe(aclArn("other"));
  });

  it("puts a missing association back", async () => {
    await protect();
    associations.clear();
    fake.writes.length = 0;
    await protect();
    expect(fake.calls()).toEqual(["AssociateWebACL"]);
  });

  it("refuses a change to another web ACL", async () => {
    await protect();
    fake.writes.length = 0;
    await expect(protect(aclArn("other"))).rejects.toThrow();
    expect(fake.calls()).toEqual([]);
  });

  it.each(["WAFNonexistentItemException", "WAFUnavailableEntityException"])(
    "tries again after %s, because a new web ACL isn't ready at once",
    async (code) => {
      await deploy();
      refuse = { call: "AssociateWebACL", code, times: 1 };
      const context = await pending(association.create(params));
      // Without a context, deploy knows that nothing was made.
      expect(context).toBeUndefined();
      await association.create(params);
      expect(associations.get(balancer)).toBe(aclArn("shop"));
    },
  );

  it("refuses a distribution, which names its web ACL itself", async () => {
    await expect(
      fake.deploy(() => {
        new WAFV2WebACLAssociation("site", {
          config: {
            ResourceArn: "arn:aws:cloudfront::123456789012:distribution/E1",
            WebACLArn: aclArn("shop"),
          },
        });
      }),
    ).rejects.toThrow("Set WebACLId of the distribution");
  });
});
