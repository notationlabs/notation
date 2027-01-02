import { afterEach, beforeEach, expect, it } from "vitest";
import {
  CloudWatchLogsLogAnomalyDetector,
  CloudWatchLogsQueryDefinition,
  CloudWatchLogsResourcePolicy,
} from "src/resources/cloudwatch-logs";
import { awsError, fakeDeploys, sdkClient } from "./fake-aws-deploy";

const group = "arn:aws:logs:us-west-2:123456789012:log-group:/shop/jobs";

let policies: Record<string, string>;
let queries: Record<string, any>[];
let detectors: Record<string, any>[];
let failures: Record<string, Error[]>;
/** The states that the next reads of a detector return. */
let states: string[];
let made: number;
/** What the create of a detector returns instead of a new one. */
let returned: string | undefined;
let deletes: boolean;
let fake: ReturnType<typeof fakeDeploys>;

const failing = (call: string) => {
  const error = failures[call]?.shift();
  if (error) throw error;
};
const lost = () =>
  Object.assign(new Error("socket hang up"), { code: "ECONNRESET" });
/** One entry on each page. */
const page = (entries: object[], nextToken = "0") => {
  const at = Number(nextToken);
  return {
    entries: entries.slice(at, at + 1),
    nextToken: at + 1 < entries.length ? String(at + 1) : undefined,
  };
};
const detector = (arn: string) => {
  const found = detectors.find((entry) => entry.anomalyDetectorArn === arn);
  if (!found) throw awsError("ResourceNotFoundException");
  return found;
};

beforeEach(() => {
  policies = {};
  queries = [];
  detectors = [];
  failures = {};
  states = [];
  made = 0;
  returned = undefined;
  deletes = true;
  fake = fakeDeploys(
    sdkClient("cloudwatch-logs", "CloudWatchLogsClient"),
    [
      CloudWatchLogsLogAnomalyDetector,
      CloudWatchLogsQueryDefinition,
      CloudWatchLogsResourcePolicy,
    ],
    {
      DescribeResourcePolicies({ policyScope, nextToken }) {
        expect(policyScope).toBe("ACCOUNT");
        const all = Object.entries(policies).map(
          ([policyName, policyDocument]) => ({ policyName, policyDocument }),
        );
        const { entries, ...rest } = page(all, nextToken);
        return { resourcePolicies: entries, ...rest };
      },
      PutResourcePolicy({ policyName, policyDocument, resourceArn }) {
        expect(resourceArn).toBeUndefined();
        policies[policyName] = policyDocument;
        failing("PutResourcePolicy");
      },
      DeleteResourcePolicy({ policyName, resourceArn }) {
        expect(resourceArn).toBeUndefined();
        if (!policies[policyName]) throw awsError("ResourceNotFoundException");
        delete policies[policyName];
      },
      DescribeQueryDefinitions({ nextToken }) {
        const { entries, ...rest } = page(queries, nextToken);
        return { queryDefinitions: entries, ...rest };
      },
      // An update removes the log groups that it leaves out.
      PutQueryDefinition({ clientToken: _, ...input }) {
        const queryDefinitionId = input.queryDefinitionId ?? `query-${++made}`;
        queries = queries.filter(
          (entry) => entry.queryDefinitionId !== queryDefinitionId,
        );
        queries.push({ ...input, queryDefinitionId });
        failing("PutQueryDefinition");
        return { queryDefinitionId };
      },
      DeleteQueryDefinition({ queryDefinitionId }) {
        if (!deletes) return { success: false };
        queries = queries.filter(
          (entry) => entry.queryDefinitionId !== queryDefinitionId,
        );
        return { success: true };
      },
      ListLogAnomalyDetectors({ filterLogGroupArn, nextToken }) {
        expect(filterLogGroupArn).toBe(group);
        const { entries, ...rest } = page(detectors, nextToken);
        return { anomalyDetectors: entries, ...rest };
      },
      CreateLogAnomalyDetector(input) {
        if (returned) return { anomalyDetectorArn: returned };
        const anomalyDetectorArn = `arn:detector:${++made}`;
        detectors.push({
          ...input,
          evaluationFrequency: input.evaluationFrequency ?? "TEN_MIN",
          anomalyDetectorArn,
          anomalyDetectorStatus: "INITIALIZING",
        });
        failing("CreateLogAnomalyDetector");
        return { anomalyDetectorArn };
      },
      GetLogAnomalyDetector({ anomalyDetectorArn }) {
        const live = detector(anomalyDetectorArn);
        return {
          ...live,
          anomalyDetectorStatus: states.shift() ?? live.anomalyDetectorStatus,
        };
      },
      UpdateLogAnomalyDetector({ anomalyDetectorArn, enabled, ...input }) {
        failing("UpdateLogAnomalyDetector");
        Object.assign(detector(anomalyDetectorArn), input, {
          anomalyDetectorStatus: enabled ? "TRAINING" : "PAUSED",
        });
      },
      DeleteLogAnomalyDetector({ anomalyDetectorArn }) {
        detector(anomalyDetectorArn);
        detectors = detectors.filter(
          (entry) => entry.anomalyDetectorArn !== anomalyDetectorArn,
        );
      },
    },
  );
});

afterEach(() => fake.restore());

const calls = () => fake.takeWrites().map(([call]) => call);

const document = (service: string) => ({
  Version: "2012-10-17" as const,
  Statement: [
    {
      Effect: "Allow" as const,
      Principal: { Service: service },
      Action: "logs:PutLogEvents",
      Resource: `${group}:*`,
    },
  ],
});
const deployPolicy = (service = "es.amazonaws.com", PolicyName = "search") =>
  fake.deploy(
    () =>
      new CloudWatchLogsResourcePolicy("search", {
        config: { PolicyName, PolicyDocument: document(service) },
      }),
  );

it("writes a policy of the account, changes it and deletes only that", async () => {
  policies.other = JSON.stringify(document("route53.amazonaws.com"));
  await deployPolicy();
  await deployPolicy();
  expect(calls()).toEqual(["PutResourcePolicy"]);
  await deployPolicy("events.amazonaws.com");
  expect(policies.search).toContain("events.amazonaws.com");
  await fake.destroy();
  expect(Object.keys(policies)).toEqual(["other"]);
});

it("never overwrites or deletes the policy of someone else", async () => {
  const theirs = JSON.stringify(document("route53.amazonaws.com"));
  policies = { other: theirs, search: theirs };
  await expect(deployPolicy()).rejects.toThrow("policy named search");
  await fake.destroy().catch(() => {});
  expect(calls()).toEqual([]);

  // A policy without statements still belongs to someone.
  policies.search = JSON.stringify({ Version: "2012-10-17", Statement: [] });
  await expect(deployPolicy()).rejects.toThrow("policy named search");
});

it("doesn't take over the policy of an interrupted deploy", async () => {
  failures.PutResourcePolicy = [lost()];
  await expect(deployPolicy()).rejects.toThrow();
  await expect(deployPolicy()).rejects.toThrow("policy named search");
  await expect(fake.destroy()).rejects.toThrow("Cannot confirm");
  expect(policies).toHaveProperty("search");
});

it("refuses another name, and keeps the policy", async () => {
  await deployPolicy();
  calls();
  await expect(deployPolicy("es.amazonaws.com", "other")).rejects.toThrow(
    "would stop the services",
  );
  expect(calls()).toEqual([]);
});

type Query = NonNullable<
  ConstructorParameters<typeof CloudWatchLogsQueryDefinition>[1]
>["config"];
const query: Query = { Name: "shop/errors", QueryString: "fields @message" };
const deployQuery = (config: Partial<Query> = {}) =>
  fake.deploy(
    () =>
      new CloudWatchLogsQueryDefinition("errors", {
        config: { ...query, ...config },
      }),
  );

it("saves a query, and keeps what someone else added to it", async () => {
  queries = [{ name: "other", queryString: "x", queryDefinitionId: "theirs" }];
  await deployQuery();
  await deployQuery();
  expect(calls()).toEqual(["PutQueryDefinition"]);

  Object.assign(queries[1]!, {
    logGroupNames: ["/shop/jobs"],
    parameters: [{ name: "level", defaultValue: "ERROR" }],
    queryLanguage: "CWLI",
  });
  await deployQuery({ QueryString: "fields @timestamp" });
  expect(queries[1]).toMatchObject({
    queryDefinitionId: "query-1",
    queryString: "fields @timestamp",
    logGroupNames: ["/shop/jobs"],
    parameters: [{ name: "level" }],
    queryLanguage: "CWLI",
  });

  await fake.destroy();
  expect(queries).toMatchObject([{ queryDefinitionId: "theirs" }]);
});

it("removes log groups and parameters only when config says so", async () => {
  const Parameters = [{ name: "level" }];
  await deployQuery({ LogGroupNames: ["/shop/jobs"], Parameters });
  await deployQuery({ Parameters });
  expect(queries[0]!.logGroupNames).toBeUndefined();
  await expect(deployQuery()).rejects.toThrow("Set Parameters to []");
  await deployQuery({ Parameters: [] });
  expect(queries[0]!.parameters).toEqual([]);
});

it("refuses a name that is taken, and reports a delete that didn't work", async () => {
  failures.PutQueryDefinition = [lost()];
  await expect(deployQuery()).rejects.toThrow();
  await expect(deployQuery()).rejects.toThrow("the query query-1");
  expect(queries).toHaveLength(1);

  await deployQuery({ Name: "shop/other" });
  deletes = false;
  await expect(fake.destroy()).rejects.toThrow("didn't delete the saved query");
});

type Detector = NonNullable<
  ConstructorParameters<typeof CloudWatchLogsLogAnomalyDetector>[1]
>["config"];
const deployDetector = (config: Partial<Detector> = {}) =>
  fake.deploy(
    () =>
      new CloudWatchLogsLogAnomalyDetector("jobs", {
        config: { LogGroupArnList: [group], DetectorName: "jobs", ...config },
      }),
  );

it("creates a detector without waiting for its training, and deletes it", async () => {
  await deployDetector({ AnomalyVisibilityTime: 7 });
  detectors[0]!.anomalyDetectorStatus = "TRAINING";
  await deployDetector({ AnomalyVisibilityTime: 7 });
  expect(calls()).toEqual(["CreateLogAnomalyDetector"]);
  await fake.destroy();
  expect(detectors).toEqual([]);
});

it("changes a detector with the settings that someone else set", async () => {
  await deployDetector({ AnomalyVisibilityTime: 7 });
  detectors[0]!.filterPattern = "ERROR";
  await deployDetector({ AnomalyVisibilityTime: 30 });
  expect(fake.takeWrites().at(-1)).toEqual([
    "UpdateLogAnomalyDetector",
    {
      anomalyDetectorArn: "arn:detector:1",
      anomalyVisibilityTime: 30,
      evaluationFrequency: "TEN_MIN",
      filterPattern: "ERROR",
      enabled: true,
    },
  ]);
  await expect(deployDetector()).rejects.toThrow(
    "how to remove AnomalyVisibilityTime",
  );
});

it("pauses a detector once, and starts it again when someone else paused it", async () => {
  await expect(deployDetector({ Enabled: false })).rejects.toThrow(
    "Deploy jobs without Enabled first",
  );
  await deployDetector();
  calls();
  failures.UpdateLogAnomalyDetector = [awsError("OperationAbortedException")];
  states = Array(5).fill("ANALYZING");
  await deployDetector({ Enabled: false });
  expect(calls()).toEqual([
    "UpdateLogAnomalyDetector",
    "UpdateLogAnomalyDetector",
  ]);
  await deployDetector();
  detectors[0]!.anomalyDetectorStatus = "PAUSED";
  await deployDetector();
  expect(detectors[0]!.anomalyDetectorStatus).toBe("TRAINING");
});

it("never takes over a detector", async () => {
  failures.CreateLogAnomalyDetector = [lost()];
  await expect(deployDetector()).rejects.toThrow();
  await expect(deployDetector()).rejects.toThrow("detector named jobs");

  // The create of another name returns the detector of the log group.
  returned = "arn:detector:1";
  await expect(deployDetector({ DetectorName: "other" })).rejects.toThrow(
    "which the log group already had",
  );
  await fake.destroy().catch(() => {});
  expect(detectors).toHaveLength(1);
});

it("reports a detector that failed", async () => {
  await deployDetector();
  detectors[0]!.anomalyDetectorStatus = "FAILED";
  await expect(deployDetector()).rejects.toThrow("failed");
  await fake.destroy();
  expect(detectors).toEqual([]);
});
