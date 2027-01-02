import { beforeEach, expect, it } from "vitest";
import { CloudWatchMetricAlarm } from "src/resources/cloudwatch";
import { cloudWatchClient } from "src/resources/cloudwatch/client";
import { fakeDeploys, lostReply } from "./fake-deploys";

type Fake = { kind: "metric" | "composite"; settings: any; tags: any };

let alarms: Map<string, Fake>;

const arnOf = (name: string) =>
  `arn:aws:cloudwatch:us-west-2:123456789012:alarm:${name}`;
const tagsOf = (arn: string) => alarms.get(arn.split(":").at(-1)!)!.tags;

const cloudWatch = fakeDeploys(CloudWatchMetricAlarm, cloudWatchClient, {
  describeAlarms({ AlarmNames, AlarmTypes = ["MetricAlarm"] }) {
    const name = AlarmNames[0];
    const alarm = alarms.get(name);
    const found = (kind: string, type: string) =>
      alarm?.kind === kind && AlarmTypes.includes(type)
        ? [{ AlarmName: name, AlarmArn: arnOf(name), ...alarm.settings }]
        : [];
    return {
      MetricAlarms: found("metric", "MetricAlarm"),
      CompositeAlarms: found("composite", "CompositeAlarm"),
    };
  },
  putMetricAlarm({ AlarmName, Tags, ...settings }) {
    alarms.set(AlarmName, {
      kind: "metric",
      // CloudWatch ignores the tags for an alarm that exists.
      tags: alarms.get(AlarmName)?.tags ?? toMap(Tags ?? []),
      settings: {
        ActionsEnabled: true,
        OKActions: [],
        AlarmActions: [],
        InsufficientDataActions: [],
        ...settings,
        Dimensions: settings.Dimensions ?? [],
        Metrics: settings.Metrics?.map((entry: any) => ({
          ...entry,
          ...(entry.MetricStat && {
            MetricStat: {
              ...entry.MetricStat,
              Metric: { Dimensions: [], ...entry.MetricStat.Metric },
            },
          }),
        })),
      },
    });
  },
  listTagsForResource: ({ ResourceARN }) => ({
    Tags: Object.entries(tagsOf(ResourceARN)).map(([Key, Value]) => ({
      Key,
      Value,
    })),
  }),
  tagResource({ ResourceARN, Tags }) {
    Object.assign(tagsOf(ResourceARN), toMap(Tags));
  },
  untagResource({ ResourceARN, TagKeys }) {
    for (const key of TagKeys) delete tagsOf(ResourceARN)[key];
  },
  deleteAlarms({ AlarmNames }) {
    for (const name of AlarmNames) alarms.delete(name);
  },
});

const toMap = (tags: { Key: string; Value: string }[]) =>
  Object.fromEntries(tags.map(({ Key, Value }) => [Key, Value]));

beforeEach(() => {
  alarms = new Map([
    ["composite", { kind: "composite", settings: {}, tags: {} }],
  ]);
});

const AlarmName = "errors";
const base = {
  AlarmName,
  ComparisonOperator: "GreaterThanThreshold" as const,
  EvaluationPeriods: 1,
  Threshold: 0,
  Metrics: [
    {
      Id: "errors",
      MetricStat: {
        Metric: { Namespace: "Shop", MetricName: "Errors" },
        Period: 60,
        Stat: "Sum",
      },
    },
  ],
};
const topics = ["arn:aws:sns:us-west-2:1:b", "arn:aws:sns:us-west-2:1:a"];

it("changes the settings and the tags with their own calls", async () => {
  const config = {
    ...base,
    AlarmDescription: "Orders fail",
    AlarmActions: topics,
    DatapointsToAlarm: 1,
    Tags: { team: "shop", stage: "dev" },
  };
  await cloudWatch.deploy(config);
  await expect(cloudWatch.deploy(config)).resolves.toBe("noop");

  await cloudWatch.deploy({ ...config, Tags: { team: "web" } });
  expect(cloudWatch.writes()).toEqual([
    ["untagResource", { ResourceARN: arnOf("errors"), TagKeys: ["stage"] }],
    [
      "tagResource",
      {
        ResourceARN: arnOf("errors"),
        Tags: [{ Key: "team", Value: "web" }],
      },
    ],
  ]);

  // A put replaces every setting, so it only has those that are left.
  await cloudWatch.deploy({ ...base, Tags: { team: "web" } });
  expect(cloudWatch.writes()).toEqual([["putMetricAlarm", base]]);
});

it("finds what someone set outside, and ignores the order of actions", async () => {
  const config = { ...base, AlarmActions: topics };
  await cloudWatch.deploy(config);
  const { settings } = alarms.get(AlarmName)!;
  settings.AlarmActions = topics.toReversed();
  await expect(cloudWatch.deploy(config)).resolves.toBe("noop");

  settings.DatapointsToAlarm = 1;
  await expect(cloudWatch.deploy(config)).resolves.toBe("drift-update");
  expect(alarms.get(AlarmName)!.settings).not.toHaveProperty(
    "DatapointsToAlarm",
  );
});

it("doesn't try to remove what CloudWatch adds to a PromQL alarm", async () => {
  const config = {
    AlarmName,
    EvaluationCriteria: { PromQLCriteria: { Query: "up == 0" } },
    EvaluationInterval: 60,
  };
  await cloudWatch.deploy(config);
  const { settings } = alarms.get(AlarmName)!;
  settings.EvaluationPeriods = 1;
  await expect(cloudWatch.deploy(config)).resolves.toBe("noop");

  settings.EvaluationInterval = 30;
  await expect(cloudWatch.deploy(config)).resolves.toBe("drift-update");
});

it.each(["theirs", "composite"])(
  "doesn't overwrite or delete the alarm %s",
  async (name) => {
    alarms.set("theirs", { kind: "metric", settings: {}, tags: {} });
    await expect(
      cloudWatch.deploy({ ...base, AlarmName: name }),
    ).rejects.toThrow(name === "theirs" ? "already exists" : name);
    expect(cloudWatch.writes()).toEqual([]);
    await cloudWatch.destroy();
    expect(cloudWatch.writes()).toEqual([]);
  },
);

it("doesn't delete an alarm of another kind that took the name", async () => {
  await cloudWatch.deploy(base);
  alarms.set(AlarmName, { kind: "composite", settings: {}, tags: {} });
  await expect(cloudWatch.destroy()).rejects.toThrow();
  expect(alarms.has(AlarmName)).toBe(true);
});

it("keeps an alarm whose create lost its reply until someone deletes it", async () => {
  cloudWatch.after.putMetricAlarm = () => {
    throw lostReply("cloudwatch", "PutMetricAlarm");
  };
  await expect(cloudWatch.deploy(base)).rejects.toThrow();
  delete cloudWatch.after.putMetricAlarm;

  await expect(cloudWatch.deploy(base)).rejects.toThrow("already exists");
  await expect(cloudWatch.destroy()).rejects.toThrow("Cannot confirm");

  alarms.delete(AlarmName);
  await cloudWatch.deploy(base);
  await cloudWatch.destroy();
  expect([...alarms.keys()]).toEqual(["composite"]);
});
