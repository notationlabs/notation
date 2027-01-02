import { afterEach, beforeEach, expect, it } from "vitest";
import { ElastiCacheCacheParameterGroup } from "src/resources/elasticache";
import { awsError, fakeDeploys, sdkClient } from "./fake-aws-deploy";

const CacheParameterGroupName = "shop-valkey";
const ARN = `arn:aws:elasticache:us-west-2:123456789012:parametergroup:${CacheParameterGroupName}`;

let group: { parameters: Record<string, string>; tags: any[] } | undefined;
let fake: ReturnType<typeof fakeDeploys>;
/** Throws for the next calls by this name, first in first out. */
let failures: Record<string, Error[]>;

const live = () => {
  if (!group) throw awsError("CacheParameterGroupNotFoundFault", "", 404);
  return group;
};
const failing = (call: string) => {
  const error = failures[call]?.shift();
  if (error) throw error;
};

beforeEach(() => {
  group = undefined;
  failures = {};
  fake = fakeDeploys(
    sdkClient("elasticache", "ElastiCacheClient"),
    [ElastiCacheCacheParameterGroup],
    {
      CreateCacheParameterGroup({ Tags = [] }) {
        group = { parameters: {}, tags: Tags };
        failing("CreateCacheParameterGroup");
      },
      DescribeCacheParameterGroups: () =>
        live() && { CacheParameterGroups: [{ CacheParameterGroupName, ARN }] },
      // Two pages, to check that the read takes both.
      DescribeCacheParameters({ Source, Marker }) {
        expect(Source).toBe("user");
        const entries = Object.entries(live().parameters);
        const from = Number(Marker ?? 0);
        return {
          Parameters: entries
            .slice(from, from + 20)
            .map(([ParameterName, ParameterValue]) => ({
              ParameterName,
              ParameterValue,
            })),
          Marker: entries.length > from + 20 ? String(from + 20) : undefined,
        };
      },
      ModifyCacheParameterGroup({ ParameterNameValues }) {
        failing("ModifyCacheParameterGroup");
        expect(ParameterNameValues.length).toBeLessThanOrEqual(20);
        for (const { ParameterName, ParameterValue } of ParameterNameValues) {
          live().parameters[ParameterName] = ParameterValue;
        }
      },
      ResetCacheParameterGroup({ ParameterNameValues, ResetAllParameters }) {
        expect(ResetAllParameters).toBeFalsy();
        for (const { ParameterName } of ParameterNameValues) {
          delete live().parameters[ParameterName];
        }
      },
      ListTagsForResource: () => ({ TagList: live().tags }),
      DeleteCacheParameterGroup() {
        live();
        failing("DeleteCacheParameterGroup");
        group = undefined;
      },
    },
  );
});

afterEach(() => fake.restore());

const deploy = (Parameters?: Record<string, string>) =>
  fake.deploy(() => {
    new ElastiCacheCacheParameterGroup("group", {
      config: {
        CacheParameterGroupName,
        CacheParameterGroupFamily: "valkey8",
        Description: "Shop",
        Parameters,
      },
    });
  });
const calls = () => fake.takeWrites().map(([call]) => call);

it("sets, changes and resets only the parameters that differ", async () => {
  const many = Object.fromEntries(
    Array.from({ length: 45 }, (_, i) => [`p${i}`, "1"]),
  );
  await deploy(many);
  expect(group!.parameters).toEqual(many);
  expect(calls()).toEqual([
    "CreateCacheParameterGroup",
    "ModifyCacheParameterGroup",
    "ModifyCacheParameterGroup",
    "ModifyCacheParameterGroup",
  ]);

  await deploy(many);
  expect(calls()).toEqual([]);

  const { p0: _, ...rest } = many;
  await deploy({ ...rest, p1: "2" });
  expect(fake.takeWrites()).toEqual([
    [
      "ResetCacheParameterGroup",
      {
        CacheParameterGroupName,
        ParameterNameValues: [{ ParameterName: "p0" }],
      },
    ],
    [
      "ModifyCacheParameterGroup",
      {
        CacheParameterGroupName,
        ParameterNameValues: [{ ParameterName: "p1", ParameterValue: "2" }],
      },
    ],
  ]);
});

it("resets a parameter that someone else set", async () => {
  await deploy();
  group!.parameters.timeout = "60";
  await deploy();
  expect(group!.parameters).toEqual({});
});

it("refuses to take over a group, and leaves it alone", async () => {
  group = { parameters: { timeout: "60" }, tags: [] };
  await expect(deploy({ timeout: "1" })).rejects.toThrow(
    "Refusing to take over an existing cache parameter group",
  );
  expect(calls()).toEqual([]);
  await fake.destroy();
  expect(group!.parameters).toEqual({ timeout: "60" });
});

it("doesn't own a group after a create whose answer was lost", async () => {
  failures.CreateCacheParameterGroup = [awsError("InternalFailure", "", 500)];
  await expect(deploy()).rejects.toThrow();
  await expect(fake.destroy()).rejects.toThrow("Cannot confirm that deploy");
  expect(group).toBeDefined();
});

it("deletes the new group when its parameters are refused", async () => {
  failures.ModifyCacheParameterGroup = [
    awsError("InvalidParameterValueException", "No such parameter"),
  ];
  await expect(deploy({ typo: "1" })).rejects.toThrow(
    /deleted the group again: .*No such parameter/,
  );
  expect(group).toBeUndefined();
  await deploy({ timeout: "60" });
  expect(group!.parameters).toEqual({ timeout: "60" });
});

it("sets the parameters again after a server error, without another create", async () => {
  failures.ModifyCacheParameterGroup = [
    awsError("InternalFailure", "", 503),
    awsError("InternalFailure", "", 500),
  ];
  await deploy({ timeout: "60" });
  expect(group!.parameters).toEqual({ timeout: "60" });
  expect(calls()).toEqual([
    "CreateCacheParameterGroup",
    "ModifyCacheParameterGroup",
    "ModifyCacheParameterGroup",
    "ModifyCacheParameterGroup",
  ]);
});

it("waits while ElastiCache still applies an earlier change", async () => {
  const busy = () =>
    awsError(
      "InvalidCacheParameterGroupStateFault",
      "The parameter timeout is being modified.",
    );
  failures.ModifyCacheParameterGroup = [busy()];
  await deploy({ timeout: "60" });
  failures.ModifyCacheParameterGroup = [busy(), busy()];
  await deploy({ timeout: "30" });
  expect(group!.parameters).toEqual({ timeout: "30" });
  expect(calls().filter((call) => call.startsWith("Create"))).toHaveLength(1);

  failures.ModifyCacheParameterGroup = Array.from({ length: 20 }, busy);
  await expect(deploy({ timeout: "10" })).rejects.toThrow("being modified");
});

it("explains why a group that a cache uses can't be deleted", async () => {
  await deploy();
  failures.DeleteCacheParameterGroup = [
    awsError("InvalidCacheParameterGroupStateFault", "It is in use."),
  ];
  await expect(fake.destroy()).rejects.toThrow(/in use.*Give the caches/);
  failures.DeleteCacheParameterGroup = [
    awsError(
      "InvalidCacheParameterGroupStateFault",
      "The parameter timeout is being modified.",
    ),
  ];
  await fake.destroy();
  expect(group).toBeUndefined();
});
