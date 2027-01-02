import { afterEach, beforeEach, expect, it } from "vitest";
import { MemoryDBParameterGroup } from "src/resources/memorydb";
import { awsError, fakeDeploys, sdkClient } from "./fake-aws-deploy";

const ParameterGroupName = "shop-valkey";
const ARN = `arn:aws:memorydb:us-west-2:123456789012:parametergroup/${ParameterGroupName}`;
const defaults = Object.fromEntries(
  Array.from({ length: 50 }, (_, i) => [`p${i}`, "0"]),
);

let group: { parameters: Record<string, string>; tags: any[] } | undefined;
let failures: Record<string, Error[]>;
let fake: ReturnType<typeof fakeDeploys>;

const live = () => {
  if (!group) throw awsError("ParameterGroupNotFoundFault", "", 404);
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
    sdkClient("memorydb", "MemoryDBClient"),
    [MemoryDBParameterGroup],
    {
      CreateParameterGroup({ Tags = [] }) {
        group = { parameters: { ...defaults }, tags: Tags };
        failing("CreateParameterGroup");
      },
      DescribeParameterGroups() {
        failing("DescribeParameterGroups");
        return (
          live() && { ParameterGroups: [{ Name: ParameterGroupName, ARN }] }
        );
      },
      // Two pages, to check that the read takes both.
      DescribeParameters({ NextToken }) {
        const entries = Object.entries(live().parameters);
        const from = Number(NextToken ?? 0);
        return {
          Parameters: entries
            .slice(from, from + 25)
            .map(([Name, Value]) => ({ Name, Value })),
          NextToken: entries.length > from + 25 ? String(from + 25) : undefined,
        };
      },
      UpdateParameterGroup({ ParameterNameValues }) {
        failing("UpdateParameterGroup");
        expect(ParameterNameValues.length).toBeLessThanOrEqual(20);
        for (const { ParameterName, ParameterValue } of ParameterNameValues) {
          live().parameters[ParameterName] = ParameterValue;
        }
      },
      ResetParameterGroup({ ParameterNames, AllParameters }) {
        expect(AllParameters).toBeFalsy();
        for (const name of ParameterNames) {
          live().parameters[name] = defaults[name]!;
        }
      },
      ListTags: () => ({ TagList: live().tags }),
      TagResource({ Tags }) {
        live().tags.push(...Tags);
      },
      UntagResource({ TagKeys }) {
        live().tags = live().tags.filter(
          ({ Key }: any) => !TagKeys.includes(Key),
        );
      },
      DeleteParameterGroup() {
        live();
        failing("DeleteParameterGroup");
        group = undefined;
      },
    },
  );
});

afterEach(() => fake.restore());

const deploy = (
  Parameters?: Record<string, string>,
  Tags?: Record<string, string>,
) =>
  fake.deploy(() => {
    new MemoryDBParameterGroup("group", {
      config: {
        ParameterGroupName,
        Family: "memorydb_valkey7",
        Parameters,
        Tags,
      },
    });
  });
const calls = () => fake.takeWrites().map(([call]) => call);

it("sets, changes and resets only the parameters that differ", async () => {
  const many = Object.fromEntries(
    Array.from({ length: 45 }, (_, i) => [`p${i}`, "1"]),
  );
  await deploy(many);
  expect(calls()).toEqual([
    "CreateParameterGroup",
    "UpdateParameterGroup",
    "UpdateParameterGroup",
    "UpdateParameterGroup",
  ]);
  await deploy(many);
  expect(calls()).toEqual([]);

  const { p0: _, ...rest } = many;
  await deploy({ ...rest, p44: "2" }, { team: "shop" });
  expect(fake.takeWrites()).toEqual([
    ["ResetParameterGroup", { ParameterGroupName, ParameterNames: ["p0"] }],
    [
      "UpdateParameterGroup",
      {
        ParameterGroupName,
        ParameterNameValues: [{ ParameterName: "p44", ParameterValue: "2" }],
      },
    ],
    [
      "TagResource",
      { ResourceArn: ARN, Tags: [{ Key: "team", Value: "shop" }] },
    ],
  ]);
  expect(group!.parameters.p0).toBe("0");
});

it("repairs its parameters, and leaves others alone", async () => {
  await deploy({ p1: "5" });
  Object.assign(group!.parameters, { p1: "6", p2: "7" });
  await deploy({ p1: "5" });
  expect(group!.parameters).toMatchObject({ p1: "5", p2: "7" });
});

it("refuses to take over a group, and leaves it alone", async () => {
  group = { parameters: { p1: "60" }, tags: [] };
  await expect(deploy({ p1: "1" })).rejects.toThrow(
    "Refusing to take over an existing MemoryDB parameter group",
  );
  await fake.destroy();
  expect(calls()).toEqual([]);
  expect(group!.parameters).toEqual({ p1: "60" });
});

it("doesn't own a group after a create whose answer was lost", async () => {
  failures.CreateParameterGroup = [awsError("InternalFailure", "", 500)];
  await expect(deploy()).rejects.toThrow();
  await expect(fake.destroy()).rejects.toThrow("Cannot confirm that deploy");
  expect(group).toBeDefined();
});

it("deletes the new group when its parameters are refused", async () => {
  failures.UpdateParameterGroup = [
    awsError("InvalidParameterValueException", "No such parameter"),
  ];
  await expect(deploy({ typo: "1" })).rejects.toThrow(
    /deleted the group again: .*No such parameter/,
  );
  expect(group).toBeUndefined();
  await deploy({ p1: "1" });
  expect(group!.parameters.p1).toBe("1");
});

it("sets the parameters again after a server error, without another create", async () => {
  failures.UpdateParameterGroup = [awsError("InternalFailure", "", 503)];
  await deploy({ p1: "1" });
  expect(calls()).toEqual([
    "CreateParameterGroup",
    "UpdateParameterGroup",
    "UpdateParameterGroup",
  ]);
});

it("doesn't take a missing service-linked role for a missing group", async () => {
  await deploy();
  calls();
  failures.DescribeParameterGroups = [
    awsError("ServiceLinkedRoleNotFoundFault", "No role"),
  ];
  await expect(deploy()).rejects.toThrow("No role");
  expect(calls()).toEqual([]);
});

it("explains why a group that a cluster uses can't be deleted", async () => {
  await deploy();
  failures.DeleteParameterGroup = [
    awsError("InvalidParameterGroupStateFault", "It is in use."),
  ];
  await expect(fake.destroy()).rejects.toThrow(/in use.*Give the clusters/);
  await fake.destroy();
  expect(group).toBeUndefined();
});
