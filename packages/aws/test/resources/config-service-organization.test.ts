import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  AWSConfigOrganizationConfigRule,
  AWSConfigOrganizationConformancePack,
  AWSConfigRetentionConfiguration,
  AWSConfigStoredQuery,
} from "src/resources/config-service";
import { lostReply } from "../settle";
import { awsError, fakeDeploys, sdkClient } from "./fake-aws-deploy";

type Live = Record<string, any> | undefined;
/** A rule or a pack, with its `state` and when it `changed`. */
let deployed: Live;
/** The states that the next reads of the status return first. */
let states: string[];
/** What a change leads to. */
let result: string | undefined;
let clock: number;
let tags: Record<string, string>;
let failures: Error[];
let retention: number | undefined;
let query: Live;
let lost: Error | undefined;
let fake: ReturnType<typeof fakeDeploys>;

const defined = (input: object) =>
  Object.fromEntries(
    Object.entries(input).filter(([, value]) => value !== undefined),
  );
const saveTags = ({ Tags }: any) => {
  for (const { Key, Value } of Tags ?? []) tags[Key] = Value;
};
const answerWrite = <T>(output?: T) => {
  const error = lost;
  lost = undefined;
  if (error) throw error;
  return output;
};

/** The answers for a rule or a pack, whose calls are the same. */
function organizationApi(kind: "ConfigRule" | "ConformancePack") {
  const name = `Organization${kind}Name`;
  const arn = `Organization${kind}Arn`;
  const code = `NoSuchOrganization${kind}Exception`;
  const state = kind === "ConfigRule" ? "OrganizationRuleStatus" : "Status";
  const find = () => {
    if (!deployed) throw awsError(code);
    return deployed;
  };
  const change = (verb: string) => {
    Object.assign(find(), {
      state: result ?? `${verb}_SUCCESSFUL`,
      changed: new Date(++clock * 1000),
    });
    states = [`${verb}_IN_PROGRESS`, `${verb}_IN_PROGRESS`];
    result = undefined;
  };
  return {
    [`PutOrganization${kind}`]({ Tags, ...input }: any) {
      const error = failures.shift();
      if (error) throw error;
      const verb = deployed ? "UPDATE" : "CREATE";
      deployed = { ...defined(input), [arn]: "arn:aws:config:::org/1" };
      change(verb);
      saveTags({ Tags });
      answerWrite();
    },
    [`DescribeOrganization${kind}s`]() {
      const { state, changed, TemplateBody, TemplateS3Uri, ...rest } =
        structuredClone(find());
      // This call leaves out the text of a policy.
      delete rest.OrganizationCustomPolicyRuleMetadata?.PolicyText;
      return { [`Organization${kind}s`]: [rest] };
    },
    [`DescribeOrganization${kind}Statuses`]() {
      const live = find();
      const now = states.shift() ?? live.state;
      if (now === "DELETE_SUCCESSFUL") deployed = undefined;
      return {
        [`Organization${kind}Statuses`]: [
          { [name]: live[name], [state]: now, LastUpdateTime: live.changed },
        ],
      };
    },
    [`GetOrganization${kind}DetailedStatus`]: () => ({
      [kind === "ConfigRule"
        ? "OrganizationConfigRuleDetailedStatus"
        : "OrganizationConformancePackDetailedStatuses"]: [
        {
          AccountId: "111122223333",
          ErrorCode: "AccessDenied",
          ErrorMessage: "No recorder.",
        },
      ],
    }),
    [`DeleteOrganization${kind}`]() {
      find();
      change("DELETE");
    },
  };
}

beforeEach(() => {
  deployed = undefined;
  states = [];
  result = undefined;
  clock = 0;
  tags = {};
  failures = [];
  retention = undefined;
  query = undefined;
  lost = undefined;
  const findRetention = () => {
    if (!retention) throw awsError("NoSuchRetentionConfigurationException");
    return { Name: "default", RetentionPeriodInDays: retention };
  };
  const findQuery = () => {
    if (!query) throw awsError("ResourceNotFoundException");
    return query;
  };
  fake = fakeDeploys(
    sdkClient("config-service", "ConfigServiceClient"),
    [
      AWSConfigOrganizationConfigRule,
      AWSConfigOrganizationConformancePack,
      AWSConfigRetentionConfiguration,
      AWSConfigStoredQuery,
    ],
    {
      ...organizationApi("ConfigRule"),
      ...organizationApi("ConformancePack"),
      GetOrganizationCustomRulePolicy: () => ({
        PolicyText: deployed!.OrganizationCustomPolicyRuleMetadata.PolicyText,
      }),
      DescribeRetentionConfigurations({ RetentionConfigurationNames: names }) {
        // AWS only fails for a name that it can't find.
        if (!names && !retention) return { RetentionConfigurations: [] };
        return { RetentionConfigurations: [findRetention()] };
      },
      PutRetentionConfiguration({ RetentionPeriodInDays }) {
        const error = failures.shift();
        if (error) throw error;
        retention = RetentionPeriodInDays;
        return answerWrite({ RetentionConfiguration: findRetention() });
      },
      DeleteRetentionConfiguration() {
        findRetention();
        retention = undefined;
      },
      PutStoredQuery({ StoredQuery, Tags }) {
        if (!query) saveTags({ Tags });
        query = {
          ...defined(StoredQuery),
          QueryId: "1",
          QueryArn: "arn:aws:config:us-west-2:123456789012:stored-query/q/1",
        };
        return answerWrite({ QueryArn: query.QueryArn });
      },
      GetStoredQuery: () => ({ StoredQuery: findQuery() }),
      DeleteStoredQuery() {
        findQuery();
        query = undefined;
      },
      ListTagsForResource: () => ({
        Tags: Object.entries(tags).map(([Key, Value]) => ({ Key, Value })),
      }),
      TagResource: saveTags,
      UntagResource({ TagKeys }) {
        for (const key of TagKeys) delete tags[key];
      },
    },
  );
});

afterEach(() => fake.restore());

const calls = () => fake.takeWrites().map(([call]) => call);

describe("AWSConfigOrganizationConfigRule", () => {
  type Config = NonNullable<
    ConstructorParameters<typeof AWSConfigOrganizationConfigRule>[1]
  >["config"];
  const OrganizationConfigRuleName = "versioning";
  const managed = { RuleIdentifier: "S3_BUCKET_VERSIONING_ENABLED" };
  const base: Config = {
    OrganizationConfigRuleName,
    OrganizationManagedRuleMetadata: managed,
  };
  const guard = (PolicyText: string): Config => ({
    OrganizationConfigRuleName,
    OrganizationCustomPolicyRuleMetadata: {
      PolicyRuntime: "guard-2.x.x",
      PolicyText,
    },
  });
  const deploy = (config: Config) =>
    fake.deploy(() => {
      new AWSConfigOrganizationConfigRule("rule", { config });
    });

  it("waits for the accounts, and then changes nothing", async () => {
    const full = {
      ...base,
      OrganizationManagedRuleMetadata: {
        ...managed,
        InputParameters: '{"a": "1", "b": "2"}',
      },
      Tags: { team: "shop" },
    };
    await deploy(full);
    expect(states).toEqual([]);
    expect(calls()).toEqual(["PutOrganizationConfigRule"]);
    deployed!.OrganizationManagedRuleMetadata.InputParameters =
      '{"b":"2","a":"1"}';
    await deploy(full);
    expect(calls()).toEqual([]);
    await deploy({ ...full, Tags: {} });
    expect(calls()).toEqual(["UntagResource"]);
  });

  it("repairs a policy that someone changed", async () => {
    await deploy(guard("rule one {}"));
    calls();
    deployed!.OrganizationCustomPolicyRuleMetadata.PolicyText = "rule two {}";
    await deploy(guard("rule one {}"));
    expect(calls()).toEqual(["PutOrganizationConfigRule"]);
    expect(deployed!.OrganizationCustomPolicyRuleMetadata.PolicyText).toBe(
      "rule one {}",
    );
  });

  it("sends back what the config doesn't set, and hides it in an error", async () => {
    await deploy(base);
    calls();
    deployed!.ExcludedAccounts = ["444455556666"];
    deployed!.OrganizationManagedRuleMetadata.TagKeyScope = "their-tag";
    const changed = {
      ...base,
      OrganizationManagedRuleMetadata: { ...managed, Description: "Checks" },
    };
    failures = [awsError("ValidationException", "Wrong scope their-tag.")];
    const error = await deploy(changed).catch((reason) => String(reason));
    expect(error).toMatch(/TagKeyScope, ExcludedAccounts|ExcludedAccounts/);
    expect(error).not.toContain("their-tag");
    await deploy(changed);
    expect(fake.takeWrites().at(-1)![1]).toMatchObject({
      OrganizationManagedRuleMetadata: {
        ...managed,
        Description: "Checks",
        TagKeyScope: "their-tag",
      },
      ExcludedAccounts: ["444455556666"],
    });
  });

  it("reports the accounts that failed, and deploys the rule again", async () => {
    result = "CREATE_FAILED";
    await expect(deploy(base)).rejects.toThrow(
      "CREATE_FAILED for the organization rule versioning. Account 111122223333: AccessDenied: No recorder.",
    );
    expect(calls()).toEqual(["PutOrganizationConfigRule"]);
    result = "UPDATE_FAILED";
    await expect(deploy(base)).rejects.toThrow("UPDATE_FAILED");
    await deploy(base);
    expect(calls()).toEqual([
      "PutOrganizationConfigRule",
      "PutOrganizationConfigRule",
    ]);
    await deploy(base);
    expect(calls()).toEqual([]);
  });

  it("waits while AWS Config works on an earlier change", async () => {
    await deploy(base);
    calls();
    failures = [awsError("ResourceInUseException", "Busy")];
    await deploy({ ...base, ExcludedAccounts: ["444455556666"] });
    expect(calls()).toEqual([
      "PutOrganizationConfigRule",
      "PutOrganizationConfigRule",
    ]);
    expect(deployed!.ExcludedAccounts).toEqual(["444455556666"]);
  });

  it("refuses to remove a setting, and another kind of rule", async () => {
    await deploy({ ...base, ExcludedAccounts: [] });
    calls();
    await expect(deploy(base)).rejects.toThrow("removes ExcludedAccounts");
    await expect(
      deploy({ ...guard("rule one {}"), ExcludedAccounts: [] }),
    ).rejects.toThrow("another kind of rule");
    await expect(deploy({ ...guard("rule one {}"), ...base })).rejects.toThrow(
      "exactly one of",
    );
    expect(calls()).toEqual([]);
  });

  it("doesn't take over a rule, also if it is being deleted", async () => {
    deployed = { OrganizationConfigRuleName, state: "CREATE_SUCCESSFUL" };
    await expect(deploy(base)).rejects.toThrow("Refusing to take over");
    deployed.state = "DELETE_IN_PROGRESS";
    await expect(deploy(base)).rejects.toThrow("still deleting");
    await fake.destroy();
    expect(calls()).toEqual([]);

    deployed = undefined;
    lost = lostReply();
    await expect(deploy(base)).rejects.toThrow();
    states = [];
    calls();
    await expect(deploy(base)).rejects.toThrow("Refusing to take over");
    expect(calls()).toEqual([]);
  });

  it("waits until all accounts have deleted the rule", async () => {
    await deploy(base);
    calls();
    result = "DELETE_FAILED";
    await expect(fake.destroy()).rejects.toThrow("DELETE_FAILED");
    expect(deployed).toBeDefined();
    await fake.destroy();
    expect(deployed).toBeUndefined();
    expect(calls()).toEqual([
      "DeleteOrganizationConfigRule",
      "DeleteOrganizationConfigRule",
    ]);
  });
});

describe("AWSConfigOrganizationConformancePack", () => {
  type Config = NonNullable<
    ConstructorParameters<typeof AWSConfigOrganizationConformancePack>[1]
  >["config"];
  const base = {
    OrganizationConformancePackName: "buckets",
    TemplateBody: "Resources: {}",
  } satisfies Config;
  const deploy = (config: Config) =>
    fake.deploy(() => {
      new AWSConfigOrganizationConformancePack("pack", { config });
    });

  it("waits for the accounts, and then changes nothing", async () => {
    await deploy({ ...base, ExcludedAccounts: [] });
    expect(calls()).toEqual(["PutOrganizationConformancePack"]);
    await deploy({ ...base, ExcludedAccounts: [] });
    expect(calls()).toEqual([]);
    await fake.destroy();
    expect(deployed).toBeUndefined();
  });

  it("sends back what the config doesn't set, and can change the source", async () => {
    await deploy(base);
    calls();
    deployed!.DeliveryS3Bucket = "theirs";
    await deploy({
      OrganizationConformancePackName: "buckets",
      TemplateS3Uri: "s3://packs/buckets.yaml",
    });
    const [[, input]] = fake.takeWrites() as any;
    expect(input).toMatchObject({
      TemplateS3Uri: "s3://packs/buckets.yaml",
      DeliveryS3Bucket: "theirs",
    });
    expect(input.TemplateBody).toBeUndefined();
  });

  it("reports the accounts that failed, and deploys the pack again", async () => {
    result = "CREATE_FAILED";
    await expect(deploy(base)).rejects.toThrow("Account 111122223333");
    await deploy(base);
    expect(calls()).toEqual([
      "PutOrganizationConformancePack",
      "PutOrganizationConformancePack",
    ]);
  });

  it("needs one source, and refuses to remove a setting", async () => {
    await expect(
      deploy({ ...base, TemplateS3Uri: "s3://packs/buckets.yaml" }),
    ).rejects.toThrow("needs either");
    await deploy({ ...base, DeliveryS3Bucket: "ours" });
    calls();
    await expect(deploy(base)).rejects.toThrow("removes DeliveryS3Bucket");
    expect(calls()).toEqual([]);
  });

  it("doesn't take over a pack", async () => {
    deployed = { OrganizationConformancePackName: "buckets" };
    deployed.state = "UPDATE_SUCCESSFUL";
    await expect(deploy(base)).rejects.toThrow("Refusing to take over");
    await fake.destroy();
    expect(calls()).toEqual([]);
  });
});

describe("AWSConfigRetentionConfiguration", () => {
  const deploy = (RetentionPeriodInDays: number, DeleteOlderHistory?: true) =>
    fake.deploy(() => {
      new AWSConfigRetentionConfiguration("retention", {
        config: {
          RetentionPeriodInDays,
          ...(DeleteOlderHistory && { DeleteOlderHistory }),
        },
      });
    });

  it("creates, changes and deletes the setting", async () => {
    await deploy(2557);
    await deploy(2557);
    expect(calls()).toEqual(["PutRetentionConfiguration"]);
    await deploy(90, true);
    expect(retention).toBe(90);
    retention = 30;
    await deploy(90, true);
    expect(retention).toBe(90);
    calls();
    await deploy(90);
    expect(calls()).toEqual([]);
    await deploy(365);
    expect(retention).toBe(365);
    await fake.destroy();
    expect(retention).toBeUndefined();
  });

  it("creates less than the default only with DeleteOlderHistory", async () => {
    await expect(deploy(2556)).rejects.toThrow("from 2557 to 2556 days");
    expect(calls()).toEqual([]);
    await deploy(30, true);
    expect(retention).toBe(30);
  });

  it("creates it again only with DeleteOlderHistory", async () => {
    await deploy(365, true);
    await deploy(365);
    retention = undefined; // Someone deleted it, so the default applies.
    await expect(deploy(365)).rejects.toThrow("DeleteOlderHistory");
    expect(retention).toBeUndefined();
    await deploy(365, true);
    expect(retention).toBe(365);
  });

  it("lowers the number only with DeleteOlderHistory", async () => {
    await deploy(2557);
    calls();
    await expect(deploy(30)).rejects.toThrow("from 2557 to 30 days");
    expect(calls()).toEqual([]);
    expect(retention).toBe(2557);
    await deploy(30, true);
    expect(retention).toBe(30);
  });

  it("never shortens what someone else made longer, unless the code does", async () => {
    await deploy(365, true);
    retention = 2557;
    await deploy(365, true);
    await deploy(365);
    await deploy(730, true);
    expect(retention).toBe(2557);
    await expect(deploy(700)).rejects.toThrow("DeleteOlderHistory");
    expect(retention).toBe(2557);
    await deploy(700, true);
    expect(retention).toBe(700);
  });

  it("shortens it in the next deploy if the first one failed", async () => {
    await deploy(365, true);
    failures = [lostReply()];
    await expect(deploy(90, true)).rejects.toThrow();
    expect(retention).toBe(365);
    await expect(deploy(90)).rejects.toThrow("DeleteOlderHistory");
    await deploy(90, true);
    expect(retention).toBe(90);
  });

  it("doesn't take over a setting, also not one of a lost create", async () => {
    retention = 2557;
    await expect(deploy(30, true)).rejects.toThrow("already keeps");
    await fake.destroy();
    expect(calls()).toEqual([]);
    retention = undefined;
    lost = lostReply();
    await expect(deploy(365, true)).rejects.toThrow();
    await expect(deploy(30, true)).rejects.toThrow("for 365 days");
    expect(retention).toBe(365);
  });
});

describe("AWSConfigStoredQuery", () => {
  type Config = ConstructorParameters<typeof AWSConfigStoredQuery>[1]["config"];
  const base: Config = { QueryName: "buckets", Expression: "SELECT arn" };
  const deploy = (config: Partial<Config> = {}) =>
    fake.deploy(() => {
      new AWSConfigStoredQuery("query", { config: { ...base, ...config } });
    });

  it("creates, changes and deletes a query", async () => {
    await deploy({ Description: "All", Tags: { team: "shop" } });
    await deploy({ Description: "All", Tags: { team: "shop" } });
    expect(calls()).toEqual(["PutStoredQuery"]);
    await deploy({ Expression: "SELECT resourceId" });
    expect(query).toMatchObject({
      Expression: "SELECT resourceId",
      Description: "",
    });
    expect(tags).toEqual({});
    await fake.destroy();
    expect(query).toBeUndefined();
  });

  it("keeps a description that someone else set", async () => {
    await deploy();
    query!.Description = "Theirs";
    await deploy({ Expression: "SELECT resourceId" });
    expect(query!.Description).toBe("Theirs");
  });

  it("doesn't take over a query, also not one of a lost create", async () => {
    lost = lostReply();
    await expect(deploy()).rejects.toThrow();
    calls();
    await expect(deploy()).rejects.toThrow("Refusing to take over");
    await fake.destroy().catch(() => {});
    expect(calls()).toEqual([]);
    expect(query).toBeDefined();
  });
});
