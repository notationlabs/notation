import { beforeEach, expect, it, vi } from "vitest";
import { ResourceOperationPendingError } from "@notation/resource";
import { CloudWatchLogsSubscriptionFilter } from "src/resources/cloudwatch-logs";
import { cloudWatchLogsClient } from "src/resources/utils/aws-clients";
import { awsError, fakeDeploys, lostReply } from "./fake-deploys";

let filters: Map<string, any>;

const logs = fakeDeploys(
  CloudWatchLogsSubscriptionFilter,
  cloudWatchLogsClient,
  {
    describeSubscriptionFilters: () => ({
      subscriptionFilters: [...filters.values()],
    }),
    putSubscriptionFilter(input) {
      filters.set(input.filterName, {
        ...input,
        // CloudWatch Logs sorts them.
        emitSystemFields: input.emitSystemFields?.toSorted(),
      });
    },
    deleteSubscriptionFilter({ filterName }) {
      filters.delete(filterName);
    },
  },
);

const base = {
  LogGroupName: "/shop/orders",
  FilterName: "errors",
  FilterPattern: "ERROR",
  DestinationArn: "arn:aws:lambda:us-west-2:123456789012:function:receiver",
};
const defaults = {
  logGroupName: "/shop/orders",
  filterName: "errors",
  filterPattern: "ERROR",
  destinationArn: base.DestinationArn,
  distribution: "ByLogStream",
  applyOnTransformedLogs: false,
};

const invalid = (message: string) =>
  awsError(
    "cloudwatch-logs",
    "PutSubscriptionFilter",
    "InvalidParameterException",
    "invalid input",
    message,
  );

beforeEach(() => {
  filters = new Map([["theirs", { ...defaults, filterName: "theirs" }]]);
});

it("puts back the defaults of what config removes, and doesn't mind the order of fields", async () => {
  const config = {
    ...base,
    Distribution: "Random" as const,
    FieldSelectionCriteria: '@aws.region = "us-west-2"',
    EmitSystemFields: ["@aws.region", "@aws.account"],
  };
  await logs.deploy(config);
  await expect(logs.deploy(config)).resolves.toBe("noop");

  await expect(logs.deploy(base)).resolves.toBe("update");
  expect(logs.writes()).toEqual([["putSubscriptionFilter", defaults]]);
  await expect(logs.deploy(base)).resolves.toBe("noop");
});

it("puts back a filter that someone pointed elsewhere", async () => {
  await logs.deploy(base);
  const { destinationArn: _, ...otlp } = defaults;
  filters.set("errors", { ...otlp, emitSystemFields: ["@aws.region"] });

  await expect(logs.deploy(base)).resolves.toBe("drift-update");
  expect(filters.get("errors")).toEqual(defaults);
});

it("doesn't overwrite or delete a filter that already has the name", async () => {
  const theirs = { ...base, FilterName: "theirs" };
  await expect(logs.deploy(theirs)).rejects.toThrow("already has a subscript");
  expect(logs.writes()).toEqual([]);
  await logs.destroy();
  expect(logs.writes()).toEqual([]);
});

it("keeps a filter whose create lost its reply until someone deletes it", async () => {
  logs.after.putSubscriptionFilter = () => {
    throw lostReply("cloudwatch-logs", "PutSubscriptionFilter");
  };
  await expect(logs.deploy(base)).rejects.toThrow();
  delete logs.after.putSubscriptionFilter;

  await expect(logs.deploy(base)).rejects.toThrow("already has a subscript");
  await expect(logs.destroy()).rejects.toThrow("Cannot confirm");
  expect(filters.has("errors")).toBe(true);

  filters.delete("errors");
  await logs.deploy(base);
  await logs.destroy();
  expect([...filters.keys()]).toEqual(["theirs"]);
});

it("waits for a new permission to apply", async () => {
  const filter = new CloudWatchLogsSubscriptionFilter("f", { config: base });
  const create = () => filter.create(base);
  const put = vi.spyOn(cloudWatchLogsClient(), "putSubscriptionFilter");

  put.mockRejectedValueOnce(
    invalid(
      "Could not execute the lambda function. Make sure you have given CloudWatch Logs permission to execute your function.",
    ),
  );
  await expect(create()).rejects.toThrow(ResourceOperationPendingError);

  put.mockRejectedValueOnce(invalid("Invalid filter pattern"));
  await expect(create()).rejects.not.toThrow(ResourceOperationPendingError);
});
