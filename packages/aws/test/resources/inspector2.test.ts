import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Inspector2Filter } from "src/resources/inspector2";
import { awsError, fakeDeploys, sdkClient } from "./fake-aws-deploy";

const ARN =
  "arn:aws:inspector2:us-west-2:123456789012:owner/123456789012/filter/1";

let filters: Record<string, any>[];
let failures: Record<string, Error[]>;
let fake: ReturnType<typeof fakeDeploys>;

const defined = (input: object) =>
  Object.fromEntries(
    Object.entries(input).filter(([, value]) => value !== undefined),
  );
const find = (arn: string) => {
  const filter = filters.find((entry) => entry.arn === arn);
  if (!filter) throw awsError("ResourceNotFoundException", "Not found", 404);
  return filter;
};

beforeEach(() => {
  filters = [];
  failures = {};
  fake = fakeDeploys(
    sdkClient("inspector2", "Inspector2Client"),
    [Inspector2Filter],
    {
      CreateFilter({ filterCriteria, ...input }) {
        filters.push({
          ...defined(input),
          criteria: filterCriteria,
          tags: input.tags ?? {},
          arn: ARN,
        });
        const error = failures.CreateFilter?.shift();
        if (error) throw error;
        return { arn: ARN };
      },
      // In two pages, so that deploy has to go through them.
      ListFilters: ({ nextToken }) =>
        nextToken ? { filters } : { filters: [], nextToken: "2" },
      UpdateFilter({ filterArn, filterCriteria, ...input }) {
        Object.assign(find(filterArn), defined(input), {
          criteria: filterCriteria,
        });
        return { arn: filterArn };
      },
      DeleteFilter({ arn }) {
        find(arn);
        filters = filters.filter((entry) => entry.arn !== arn);
      },
      TagResource: ({ resourceArn, tags }) =>
        void Object.assign(find(resourceArn).tags, tags),
      UntagResource({ resourceArn, tagKeys }) {
        for (const key of tagKeys) delete find(resourceArn).tags[key];
      },
    },
  );
});

afterEach(() => fake.restore());

const calls = () => fake.takeWrites().map(([call]) => call);

describe("Inspector2Filter", () => {
  type Config = ConstructorParameters<typeof Inspector2Filter>[1]["config"];
  const base = {
    Name: "sandbox",
    Action: "SUPPRESS",
    FilterCriteria: {
      awsAccountId: [{ comparison: "EQUALS", value: "123456789012" }],
      severity: [
        { comparison: "EQUALS", value: "LOW" },
        { comparison: "EQUALS", value: "MEDIUM" },
      ],
    },
  } satisfies Config;
  const full = {
    ...base,
    FilterCriteria: {
      ...base.FilterCriteria,
      portRange: [{ beginInclusive: 0, endInclusive: 1024 }],
    },
    Description: "Findings of the sandbox",
    Reason: "Nobody else uses it",
    Tags: { team: "shop" },
  } satisfies Config;
  const deploy = (config: Config) =>
    fake.deploy(() => {
      new Inspector2Filter("sandbox", { config });
    });

  it("creates a filter, and then changes nothing", async () => {
    await deploy(full);
    filters[0]!.criteria.severity.reverse();
    await deploy(full);
    expect(calls()).toEqual(["CreateFilter"]);
  });

  it("compares the times of a condition", async () => {
    // State can't store the Date of the fake clock.
    vi.useRealTimers();
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const before = (time: string): Config => ({
      ...base,
      FilterCriteria: { firstObservedAt: [{ endInclusive: new Date(time) }] },
    });
    await deploy(before("2027-01-01T00:00:00Z"));
    await deploy(before("2027-01-01T00:00:00Z"));
    expect(calls()).toEqual(["CreateFilter"]);
    await deploy(before("2027-01-02T00:00:00Z"));
    expect(calls()).toEqual(["UpdateFilter"]);
    const live = filters[0]!.criteria.firstObservedAt[0].endInclusive;
    expect(live.toISOString()).toBe("2027-01-02T00:00:00.000Z");
    filters[0]!.criteria.firstObservedAt[0].endInclusive = new Date(0);
    await deploy(before("2027-01-02T00:00:00Z"));
    expect(calls()).toEqual(["UpdateFilter"]);
  });

  it("repairs a condition that someone added", async () => {
    await deploy(full);
    filters[0]!.criteria.title = [{ comparison: "EQUALS", value: "x" }];
    await deploy(full);
    expect(filters[0]!.criteria).toEqual(full.FilterCriteria);
  });

  it("sends back what the config doesn't set", async () => {
    await deploy(base);
    fake.takeWrites();
    Object.assign(filters[0]!, { description: "Theirs", reason: "Old" });
    await deploy({ ...base, Name: "playground", Action: "NONE" });
    expect(fake.takeWrites()).toEqual([
      [
        "UpdateFilter",
        {
          filterArn: ARN,
          name: "playground",
          action: "NONE",
          filterCriteria: base.FilterCriteria,
          description: "Theirs",
          reason: "Old",
        },
      ],
    ]);
  });

  it("refuses to remove a setting", async () => {
    await deploy(full);
    calls();
    await expect(deploy({ ...full, Reason: undefined })).rejects.toThrow(
      "removes Reason",
    );
    expect(calls()).toEqual([]);
  });

  it("doesn't take over a filter with the same name", async () => {
    filters = [{ name: "sandbox", arn: "theirs" }];
    await expect(deploy(base)).rejects.toThrow("Refusing to take over");
    await fake.destroy();
    expect(calls()).toEqual([]);
  });

  it("doesn't create a second filter after a lost create", async () => {
    failures.CreateFilter = [
      awsError("InternalServerException", "Server error", 500),
    ];
    await expect(deploy(base)).rejects.toThrow();
    await expect(deploy(base)).rejects.toThrow("Refusing to take over");
    expect(filters).toHaveLength(1);
  });

  it("changes only the tags, and deletes the filter", async () => {
    await deploy(full);
    calls();
    await deploy({ ...full, Tags: { owner: "me" } });
    expect(calls()).toEqual(["UntagResource", "TagResource"]);
    expect(filters[0]!.tags).toEqual({ owner: "me" });
    await fake.destroy();
    expect(filters).toEqual([]);
  });

  it("succeeds when someone else deleted the filter", async () => {
    await deploy(base);
    filters = [];
    await fake.destroy();
  });
});
