import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  CloudWatchDashboard,
  CloudWatchInsightRule,
} from "src/resources/cloudwatch";
import { lostReply } from "../settle";
import { awsError, fakeDeploys, sdkClient } from "./fake-aws-deploy";

type Live = Record<string, any>;
let dashboards: Map<string, string>;
let insightRules: Map<string, Live>;
let tags: Record<string, string>;
/** The code that CloudWatch sends for a missing dashboard. */
let missing: string;
let lost: Error | undefined;
/** What the next call reports in place of an error. */
let failure: Live | undefined;
let fake: ReturnType<typeof fakeDeploys>;

const saveTags = (list: any) => {
  for (const { Key, Value } of list ?? []) tags[Key] = Value;
};
const answerWrite = () => {
  const error = lost;
  lost = undefined;
  if (error) throw error;
};
const takeFailures = () => {
  const Failures = failure ? [failure] : [];
  failure = undefined;
  return { Failures };
};
const setState = (State: string) => (input: any) => {
  const answer = takeFailures();
  if (answer.Failures.length === 0) {
    insightRules.get(input.RuleNames[0])!.State = State;
  }
  return answer;
};
const arnOf = (name: string) =>
  `arn:aws:cloudwatch::123456789012:dashboard/${name}`;

beforeEach(() => {
  dashboards = new Map();
  insightRules = new Map();
  tags = {};
  missing = "ResourceNotFound";
  lost = undefined;
  failure = undefined;
  fake = fakeDeploys(
    sdkClient("cloudwatch", "CloudWatchClient"),
    [CloudWatchDashboard, CloudWatchInsightRule],
    {
      GetDashboard({ DashboardName }) {
        const DashboardBody = dashboards.get(DashboardName);
        if (!DashboardBody) throw awsError(missing, missing, 404);
        return {
          DashboardName,
          DashboardBody,
          DashboardArn: arnOf(DashboardName),
        };
      },
      PutDashboard({ DashboardName, DashboardBody, Tags }) {
        if (!dashboards.has(DashboardName)) saveTags(Tags);
        dashboards.set(DashboardName, DashboardBody);
        answerWrite();
        return { DashboardValidationMessages: [] };
      },
      DeleteDashboards({ DashboardNames: [name] }) {
        if (!dashboards.delete(name)) throw awsError(missing, missing, 404);
      },
      // Each rule is on a page of its own.
      DescribeInsightRules({ NextToken }) {
        const all = [...insightRules.values()];
        const index = Number(NextToken ?? 0);
        return {
          InsightRules: all.slice(index, index + 1),
          NextToken: index + 1 < all.length ? String(index + 1) : undefined,
        };
      },
      PutInsightRule({ RuleName, RuleDefinition, RuleState, Tags, ...rest }) {
        if (!insightRules.has(RuleName)) saveTags(Tags);
        insightRules.set(RuleName, {
          Name: RuleName,
          Definition: RuleDefinition,
          State: RuleState,
          ManagedRule: false,
          ...rest,
        });
        answerWrite();
      },
      EnableInsightRules: setState("ENABLED"),
      DisableInsightRules: setState("DISABLED"),
      DeleteInsightRules({ RuleNames: [name] }) {
        const answer = takeFailures();
        if (answer.Failures.length === 0 && !insightRules.delete(name)) {
          return { Failures: [{ FailureCode: "404" }] };
        }
        return answer;
      },
      ListTagsForResource: () => ({
        Tags: Object.entries(tags).map(([Key, Value]) => ({ Key, Value })),
      }),
      TagResource: ({ Tags }) => saveTags(Tags),
      UntagResource({ TagKeys }) {
        for (const key of TagKeys) delete tags[key];
      },
    },
  );
});

afterEach(() => fake.restore());

const calls = () => fake.takeWrites().map(([call]) => call);

describe("CloudWatchDashboard", () => {
  const body = (title: string) => ({
    widgets: [{ type: "text", x: 0, properties: { markdown: title } }],
  });
  const deploy = (
    title = "Shop",
    Tags?: Record<string, string>,
    DashboardName = "shop",
  ) =>
    fake.deploy(() => {
      new CloudWatchDashboard("dashboard", {
        config: { DashboardName, DashboardBody: body(title), Tags },
      });
    });

  it.each(["ResourceNotFound", "DashboardNotFoundError"])(
    "creates, changes and deletes a dashboard with the code %s",
    async (code) => {
      missing = code;
      await deploy("Shop", { team: "shop" });
      expect(calls()).toEqual(["PutDashboard"]);
      expect(tags).toEqual({ team: "shop" });
      await deploy("Shop", { team: "shop" });
      expect(calls()).toEqual([]);
      await deploy("Orders", { owner: "me" });
      expect(calls()).toEqual(["PutDashboard", "UntagResource", "TagResource"]);
      expect(JSON.parse(dashboards.get("shop")!)).toEqual(body("Orders"));
      expect(tags).toEqual({ owner: "me" });
      await fake.destroy();
      expect(dashboards.size).toBe(0);
    },
  );

  it("repairs a body that someone changed, and not its form", async () => {
    await deploy();
    calls();
    const [widget] = body("Shop").widgets;
    dashboards.set(
      "shop",
      JSON.stringify(
        {
          widgets: [{ properties: widget!.properties, x: 0, type: "text" }],
        },
        null,
        2,
      ),
    );
    await deploy();
    expect(calls()).toEqual([]);
    dashboards.set("shop", JSON.stringify(body("Theirs")));
    await deploy();
    expect(calls()).toEqual(["PutDashboard"]);
    expect(dashboards.get("shop")).toContain("Shop");
  });

  it("doesn't take over a dashboard, also not one of a lost create", async () => {
    dashboards.set("shop", "{}");
    await expect(deploy()).rejects.toThrow("already has a dashboard");
    await fake.destroy();
    expect(calls()).toEqual([]);
    dashboards.clear();
    lost = lostReply();
    await expect(deploy()).rejects.toThrow();
    calls();
    await expect(deploy()).rejects.toThrow("already has a dashboard");
    await fake.destroy().catch(() => {});
    expect(calls()).toEqual([]);
    expect(dashboards.size).toBe(1);
  });

  it("makes a dashboard with a new name before it deletes the old one", async () => {
    await deploy();
    calls();
    dashboards.set("taken", "{}");
    await expect(deploy("Shop", undefined, "taken")).rejects.toThrow(
      "already has a dashboard",
    );
    expect(dashboards.has("shop")).toBe(true);
    await deploy("Shop", undefined, "orders");
    expect(calls()).toEqual(["PutDashboard", "DeleteDashboards"]);
    expect([...dashboards.keys()].sort()).toEqual(["orders", "taken"]);
  });

  it("destroys a dashboard that is already gone", async () => {
    await deploy();
    dashboards.clear();
    await fake.destroy();
  });
});

describe("CloudWatchInsightRule", () => {
  type Config = ConstructorParameters<
    typeof CloudWatchInsightRule
  >[1]["config"];
  const base = {
    Name: "top-callers",
    State: "ENABLED",
    Definition: {
      Schema: { Name: "CloudWatchLogRule", Version: 1 },
      LogGroupNames: ["/aws/lambda/orders"],
      LogFormat: "JSON",
      Contribution: { Keys: ["$.ip"], Filters: [] },
      AggregateOn: "Count",
    },
  } satisfies Config;
  const other = (Name: string) => ({
    Name,
    Definition: "{}",
    State: "ENABLED",
    ManagedRule: true,
  });
  const live = () => insightRules.get(base.Name)!;
  const deploy = (config: Config = base) =>
    fake.deploy(() => {
      new CloudWatchInsightRule("rule", { config });
    });

  beforeEach(() => {
    insightRules.set("first", other("first"));
    insightRules.set("second", other("second"));
  });

  it("creates a rule, and then changes nothing", async () => {
    await deploy({ ...base, Tags: { team: "shop" } });
    expect(calls()).toEqual(["PutInsightRule"]);
    await deploy({ ...base, Tags: { team: "shop" } });
    expect(calls()).toEqual([]);
  });

  it("turns the rule off with its own call", async () => {
    await deploy();
    calls();
    await deploy({ ...base, State: "DISABLED" });
    expect(calls()).toEqual(["DisableInsightRules"]);
    live().State = "ENABLED";
    await deploy({ ...base, State: "DISABLED" });
    expect(live().State).toBe("DISABLED");
  });

  it("keeps the live state and settings in a put", async () => {
    await deploy();
    calls();
    live().ApplyOnTransformedLogs = true;
    const Definition = { ...base.Definition, AggregateOn: "Sum" };
    await deploy({ ...base, Definition, State: "DISABLED" });
    const [[, put], [toggle]] = fake.takeWrites() as any;
    expect(put).toMatchObject({
      RuleState: "ENABLED",
      ApplyOnTransformedLogs: true,
    });
    expect(toggle).toBe("DisableInsightRules");
  });

  it("turns off a setting that the config removes", async () => {
    await deploy({ ...base, ApplyOnTransformedLogs: true });
    await deploy();
    expect(live().ApplyOnTransformedLogs).toBe(false);
  });

  it("reports a change that CloudWatch refuses without an error", async () => {
    await deploy();
    failure = { FailureCode: "Limit", FailureDescription: "Too many rules." };
    await expect(deploy({ ...base, State: "DISABLED" })).rejects.toThrow(
      "couldn't disable the rule top-callers: Limit: Too many rules.",
    );
    failure = { FailureCode: "Busy", FailureDescription: "Try later." };
    await expect(fake.destroy()).rejects.toThrow("couldn't delete the rule");
    expect(live()).toBeDefined();
    await fake.destroy();
    expect(live()).toBeUndefined();
  });

  it("destroys a rule that is already gone", async () => {
    await deploy();
    insightRules.delete(base.Name);
    await fake.destroy();
    expect(insightRules.size).toBe(2);
  });

  it("doesn't take over a rule on a later page", async () => {
    insightRules.set(base.Name, other(base.Name));
    await expect(deploy()).rejects.toThrow("already has a Contributor");
    await fake.destroy();
    expect(calls()).toEqual([]);
  });
});
