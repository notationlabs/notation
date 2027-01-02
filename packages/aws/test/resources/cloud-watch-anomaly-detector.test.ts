import { afterEach, beforeEach, expect, it } from "vitest";
import {
  CloudWatchAnomalyDetector,
  type CloudWatchAnomalyDetectorUpdateParams,
} from "src/resources/cloudwatch";
import { awsError, fakeDeploys, sdkClient } from "./fake-aws-deploy";

let detectors: Record<string, any>[];
let failures: Error[];
let made: number;
let fake: ReturnType<typeof fakeDeploys>;

beforeEach(() => {
  detectors = [];
  failures = [];
  made = 0;
  fake = fakeDeploys(
    sdkClient("cloudwatch", "CloudWatchClient"),
    [CloudWatchAnomalyDetector],
    {
      // One detector on each page.
      DescribeAnomalyDetectors({
        AnomalyDetectorIds,
        AnomalyDetectorTypes,
        NextToken = "0",
      }) {
        expect(AnomalyDetectorTypes).toEqual(["SINGLE_METRIC", "METRIC_MATH"]);
        const at = Number(NextToken);
        const found = detectors.filter(
          ({ AnomalyDetectorId }) =>
            !AnomalyDetectorIds ||
            AnomalyDetectorIds.includes(AnomalyDetectorId),
        );
        return {
          AnomalyDetectors: found.slice(at, at + 1),
          NextToken: at + 1 < found.length ? String(at + 1) : undefined,
        };
      },
      // Changes the detector of the same metric, as CloudWatch does.
      PutAnomalyDetector(input) {
        const subject = JSON.stringify([
          input.SingleMetricAnomalyDetector,
          input.MetricMathAnomalyDetector,
        ]);
        let detector = detectors.find((entry) => entry.subject === subject);
        if (!detector) {
          detector = { AnomalyDetectorId: `id-${++made}`, subject };
          detectors.push(detector);
        }
        Object.assign(detector, input);
        const error = failures.shift();
        if (error) throw error;
        return { AnomalyDetectorId: detector.AnomalyDetectorId };
      },
      DeleteAnomalyDetector({ AnomalyDetectorId }) {
        const at = detectors.findIndex(
          (entry) => entry.AnomalyDetectorId === AnomalyDetectorId,
        );
        if (at === -1) throw awsError("ResourceNotFoundException");
        detectors.splice(at, 1);
      },
    },
  );
});

afterEach(() => fake.restore());

type Config = NonNullable<
  ConstructorParameters<typeof CloudWatchAnomalyDetector>[1]
>["config"];
const metric = {
  Namespace: "AWS/Lambda",
  MetricName: "Duration",
  Dimensions: [{ Name: "FunctionName", Value: "orders" }],
  Stat: "Average",
};
const outage = {
  StartTime: "2027-01-01T00:00:00Z",
  EndTime: "2027-01-01T06:00:00Z",
};
const deploy = (config: Config) =>
  fake.deploy(() => new CloudWatchAnomalyDetector("latency", { config }));
const single = (
  Configuration?: CloudWatchAnomalyDetectorUpdateParams["Configuration"],
): Config => ({ SingleMetricAnomalyDetector: metric, Configuration });
const calls = () => fake.takeWrites().map(([call]) => call);

it("creates a detector with dates, and then changes nothing", async () => {
  await deploy(single({ ExcludedTimeRanges: [outage] }));
  const [[, request]] = fake.takeWrites() as [[string, any]];
  expect(request.Configuration.ExcludedTimeRanges[0].StartTime).toEqual(
    new Date(outage.StartTime),
  );
  await deploy(single({ ExcludedTimeRanges: [outage] }));
  expect(calls()).toEqual([]);
});

it("updates a detector with the settings that someone else set", async () => {
  await deploy(single({ AdaptationSpeed: "FAST" }));
  detectors[0]!.Configuration.MetricTimezone = "UTC";
  detectors[0]!.MetricCharacteristics = { PeriodicSpikes: true };
  await deploy(single({ AdaptationSpeed: "SLOW" }));
  expect(detectors).toHaveLength(1);
  expect(detectors[0]).toMatchObject({
    Configuration: { AdaptationSpeed: "SLOW", MetricTimezone: "UTC" },
    MetricCharacteristics: { PeriodicSpikes: true },
  });
});

it("refuses to remove a setting or to change the metric", async () => {
  await deploy(single({ AdaptationSpeed: "FAST" }));
  calls();
  await expect(deploy(single({}))).rejects.toThrow(
    "how to remove Configuration.AdaptationSpeed",
  );
  await expect(deploy(single())).rejects.toThrow("how to remove Configuration");
  await expect(
    deploy({
      SingleMetricAnomalyDetector: { ...metric, Stat: "p90" },
      Configuration: { AdaptationSpeed: "FAST" },
    }),
  ).rejects.toThrow();
  expect(calls()).toEqual([]);
});

const theirs = (fields: object) => ({
  AnomalyDetectorId: "theirs",
  subject: "theirs",
  ...fields,
});

it.each([
  { SingleMetricAnomalyDetector: metric },
  // The old form of the answer.
  metric,
  { SingleMetricAnomalyDetector: { ...metric, AccountId: "123456789012" } },
])("refuses a metric that has a detector: %j", async (fields) => {
  detectors = [
    theirs({
      AnomalyDetectorId: "other",
      SingleMetricAnomalyDetector: { ...metric, Dimensions: [] },
    }),
    theirs(fields),
  ];
  await expect(deploy(single())).rejects.toThrow("the anomaly detector theirs");
  await fake.destroy().catch(() => {});
  expect(calls()).toEqual([]);
});

const queries = (Expression: string) => ({
  MetricDataQueries: [
    { Id: "rate", Expression, ReturnData: true },
    {
      Id: "errors",
      MetricStat: {
        Metric: { Namespace: "AWS/Lambda", MetricName: "Errors" },
        Period: 60,
        Stat: "Sum",
      },
    },
  ],
});

it("compares expressions without the defaults that CloudWatch adds", async () => {
  const live = queries("errors / 2");
  detectors = [
    theirs({
      MetricMathAnomalyDetector: {
        MetricDataQueries: [
          { ...live.MetricDataQueries[1], ReturnData: false },
          { ...live.MetricDataQueries[0], Label: "rate" },
        ],
      },
    }),
  ];
  await expect(
    deploy({ MetricMathAnomalyDetector: queries("errors / 2") }),
  ).rejects.toThrow("the anomaly detector theirs");
  await deploy({ MetricMathAnomalyDetector: queries("errors / 3") });
  expect(detectors).toHaveLength(2);
  await fake.destroy();
  expect(detectors).toMatchObject([{ AnomalyDetectorId: "theirs" }]);
});

it("doesn't take over the detector of an interrupted deploy", async () => {
  failures = [
    Object.assign(new Error("socket hang up"), { code: "ECONNRESET" }),
  ];
  await expect(deploy(single())).rejects.toThrow();
  await expect(deploy(single())).rejects.toThrow("the anomaly detector id-1");
  expect(calls()).toEqual(["PutAnomalyDetector"]);
});

it("reports that CloudWatch changed another detector", async () => {
  await deploy(single({ AdaptationSpeed: "FAST" }));
  detectors[0]!.subject = "moved";
  await expect(deploy(single({ AdaptationSpeed: "SLOW" }))).rejects.toThrow(
    "changed the anomaly detector id-2 instead of id-1",
  );
});

it("needs either a metric or an expression", async () => {
  await expect(deploy({})).rejects.toThrow("needs either");
  await expect(
    deploy({ ...single(), MetricMathAnomalyDetector: queries("errors") }),
  ).rejects.toThrow("needs either");
});

it("accepts that the detector is already gone", async () => {
  await deploy(single());
  detectors = [];
  await fake.destroy();
  expect(await fake.runtime.state.values()).toEqual([]);
});
