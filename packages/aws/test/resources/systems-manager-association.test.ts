import { afterEach, beforeEach, expect, it } from "vitest";
import { SystemsManagerAssociation } from "src/resources/ssm";
import { awsError, fakeDeploys, sdkClient } from "./fake-aws-deploy";

let associations: Map<string, Record<string, any>>;
let tags: Record<string, string>;
let failures: Record<string, Error[]>;
let fake: ReturnType<typeof fakeDeploys>;
let made: number;

const failing = (call: string) => {
  const error = failures[call]?.shift();
  if (error) throw error;
};
const find = (id: string) => {
  const found = associations.get(id);
  // AWS can answer with 400, where the blueprint records 404.
  if (!found) throw awsError("AssociationDoesNotExist");
  return found;
};

beforeEach(() => {
  associations = new Map();
  tags = {};
  failures = {};
  made = 0;
  fake = fakeDeploys(
    sdkClient("ssm", "SSMClient"),
    [SystemsManagerAssociation],
    {
      // The filter of the first page can match nothing.
      ListAssociations: ({ NextToken, AssociationFilterList: [filter] }) =>
        NextToken
          ? {
              Associations: [...associations.values()].filter(
                (entry) => entry[filter.key] === filter.value,
              ),
            }
          : { Associations: [], NextToken: "2" },
      CreateAssociation({ Tags, ...input }) {
        const AssociationId = `id-${++made}`;
        associations.set(AssociationId, {
          ...input,
          AssociationId,
          AssociationVersion: "1",
        });
        for (const { Key, Value } of Tags ?? []) tags[Key] = Value;
        failing("CreateAssociation");
        return { AssociationDescription: associations.get(AssociationId) };
      },
      DescribeAssociation: ({ AssociationId }) => ({
        AssociationDescription: {
          CalendarNames: [],
          TargetLocations: [],
          MaxConcurrency: "100%",
          ...find(AssociationId),
        },
      }),
      // An update removes what it leaves out.
      UpdateAssociation({ AssociationId, AssociationVersion, ...input }) {
        failing("UpdateAssociation");
        expect(AssociationVersion).toBe(find(AssociationId).AssociationVersion);
        associations.set(AssociationId, {
          ...input,
          AssociationId,
          AssociationVersion: String(Number(AssociationVersion) + 1),
        });
      },
      DeleteAssociation({ AssociationId }) {
        find(AssociationId);
        associations.delete(AssociationId);
      },
      ListTagsForResource: () => ({
        TagList: Object.entries(tags).map(([Key, Value]) => ({ Key, Value })),
      }),
      AddTagsToResource({ Tags }) {
        for (const { Key, Value } of Tags) tags[Key] = Value;
      },
      RemoveTagsFromResource({ TagKeys }) {
        for (const key of TagKeys) delete tags[key];
      },
    },
  );
});

afterEach(() => fake.restore());

type Config = NonNullable<
  ConstructorParameters<typeof SystemsManagerAssociation>[1]
>["config"];
const base: Config = {
  Name: "shop-restart",
  AssociationName: "shop-nightly",
  Targets: [{ Key: "tag:app", Values: ["shop"] }],
  ScheduleExpression: "cron(0 2 * * ? *)",
};
const deploy = (config: Partial<Config> = {}) =>
  fake.deploy(
    () =>
      new SystemsManagerAssociation("nightly", {
        config: { ...base, ...config },
      }),
  );
const calls = () => fake.takeWrites().map(([call]) => call);

it("creates an association and then changes nothing", async () => {
  await deploy({ Tags: { team: "shop" } });
  await deploy({ Tags: { team: "shop" } });
  expect(calls()).toEqual(["CreateAssociation"]);
  await deploy({ Tags: {} });
  expect(calls()).toEqual(["RemoveTagsFromResource"]);
});

it("keeps what someone else set, and never saves their parameters", async () => {
  await deploy({ MaxErrors: "1" });
  Object.assign(associations.get("id-1")!, {
    Parameters: { password: ["hunter2-hunter2"] },
    TargetMaps: [{ InstanceId: ["i-1"] }],
    Duration: 2,
  });
  calls();
  await deploy({ MaxErrors: "10%" });
  const [[, request]] = fake.takeWrites() as [[string, any]];
  expect(request).toMatchObject({
    ...base,
    MaxErrors: "10%",
    Parameters: { password: ["hunter2-hunter2"] },
    TargetMaps: [{ InstanceId: ["i-1"] }],
    Duration: 2,
  });
  // AWS refuses an empty list here.
  expect(request).not.toHaveProperty("TargetLocations");
  const saved = JSON.stringify(await fake.runtime.state.values());
  expect(saved + JSON.stringify(fake.events)).not.toContain("hunter2");
});

it("removes a setting that config no longer has", async () => {
  await deploy({ MaxErrors: "1", Duration: 3 });
  await deploy({ MaxErrors: "1" });
  expect(associations.get("id-1")).not.toHaveProperty("Duration", 3);
});

it("sets back a setting that someone else changed", async () => {
  await deploy();
  associations.get("id-1")!.ScheduleExpression = "rate(1 hour)";
  await deploy();
  expect(associations.get("id-1")!.ScheduleExpression).toBe(
    base.ScheduleExpression,
  );
});

it("hides the parameters in an error", async () => {
  await deploy();
  associations.get("id-1")!.Parameters = { password: ["hunter2-hunter2"] };
  failures.UpdateAssociation = [
    awsError("InvalidParameters", "hunter2-hunter2 isn't valid"),
  ];
  const error: Error = await deploy({ MaxErrors: "1" }).then(
    () => expect.unreachable(),
    (caught) => caught,
  );
  expect(error.message).toContain("isn't valid");
  expect(error.message + JSON.stringify(fake.events)).not.toContain("hunter2");
});

it("refuses a name that is taken, also after a lost answer", async () => {
  failures.CreateAssociation = [
    Object.assign(new Error("socket hang up"), { code: "ECONNRESET" }),
  ];
  await expect(deploy()).rejects.toThrow();
  await expect(deploy()).rejects.toThrow("named shop-nightly already exists");
  expect(associations.size).toBe(1);
  await fake.destroy().catch(() => {});
  expect(associations.size).toBe(1);
});

it("deletes an association, and accepts that it is gone", async () => {
  await deploy();
  associations.clear();
  await fake.destroy();
  expect(await fake.runtime.state.values()).toEqual([]);
});

it("says what to do when AWS has such an association", async () => {
  failures.CreateAssociation = [awsError("AssociationAlreadyExists")];
  await expect(deploy()).rejects.toThrow("delete it in State Manager");
});
