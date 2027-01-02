import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DocDBClusterParameterGroup } from "src/resources/docdb";
import {
  NeptuneDBClusterParameterGroup,
  NeptuneDBParameterGroup,
} from "src/resources/neptune";
import { fakeDeploys, refusal } from "./fake-deploy";

// The tests of RDS's groups cover what these share with them, such as the
// order of the calls and recovery. These cover the calls of each service.
vi.mock("src/resources/utils/wait", async (original) =>
  (await import("./short-waits")).shortWaits(original),
);

type Live = {
  ParameterName: string;
  ParameterValue: string;
  ApplyType: string;
  Source: string;
};
type Tag = { Key: string; Value: string };

const defaults: Live[] = [
  ["audit", "off", "dynamic"],
  ["timeout", "120000", "static"],
  ["streams", "0", "static"],
].map(([ParameterName, ParameterValue, ApplyType]) => ({
  ParameterName: ParameterName!,
  ParameterValue: ParameterValue!,
  ApplyType: ApplyType!,
  Source: "engine-default",
}));

describe.each([
  {
    name: "NeptuneDBClusterParameterGroup",
    Group: NeptuneDBClusterParameterGroup,
    service: "neptune",
    client: "NeptuneClient",
    prefix: "DBCluster",
    resetFlag: {},
  },
  {
    name: "NeptuneDBParameterGroup",
    Group: NeptuneDBParameterGroup,
    service: "neptune",
    client: "NeptuneClient",
    prefix: "DB",
    // Without it, Neptune would reset the whole group.
    resetFlag: { ResetAllParameters: false },
  },
  {
    name: "DocDBClusterParameterGroup",
    Group: DocDBClusterParameterGroup,
    service: "docdb",
    client: "DocDBClient",
    prefix: "DBCluster",
    resetFlag: {},
  },
])("$name", ({ Group, service, client, prefix, resetFlag }) => {
  const Name = `${prefix}ParameterGroupName`;
  const call = (verb: string) => `${verb}${prefix}ParameterGroup`;
  const ARN = "arn:aws:rds:us-east-1:123456789012:pg:shop";
  let group: Map<string, Live> | undefined;
  let tags: Tag[];
  let refuseModify: boolean;
  let inUse: boolean;
  let fake: ReturnType<typeof fakeDeploys>;

  const find = () => {
    if (!group) throw refusal("DBParameterGroupNotFoundFault", 404);
    return group;
  };
  const answers: Record<string, (input: any) => unknown> = {
    [call("Create")]: (input) => {
      if (group) throw refusal("DBParameterGroupAlreadyExistsFault");
      group = new Map(
        defaults.map((entry) => [entry.ParameterName, { ...entry }]),
      );
      tags = input.Tags ?? [];
    },
    [`Describe${prefix}ParameterGroups`]: () =>
      find() && {
        [`${prefix}ParameterGroups`]: [
          { [Name]: "shop", [`${prefix}ParameterGroupArn`]: ARN },
        ],
      },
    // A page for each parameter.
    [`Describe${prefix}Parameters`]: ({ Marker = "0" }) => {
      const all = [...find().values()];
      const next = Number(Marker) + 1;
      return {
        Parameters: [all[Number(Marker)]],
        Marker: next < all.length ? String(next) : undefined,
      };
    },
    [call("Modify")]: ({ Parameters }) => {
      if (refuseModify) throw refusal("InvalidParameterValue");
      for (const { ParameterName, ParameterValue } of Parameters) {
        Object.assign(find().get(ParameterName)!, {
          ParameterValue,
          Source: "user",
        });
      }
    },
    [call("Reset")]: ({ Parameters }) => {
      for (const { ParameterName } of Parameters) {
        find().set(ParameterName, {
          ...defaults.find((entry) => entry.ParameterName === ParameterName)!,
        });
      }
    },
    [call("Delete")]: () => {
      find();
      if (inUse) throw refusal("InvalidDBParameterGroupStateFault");
      group = undefined;
    },
    ListTagsForResource: ({ ResourceName }) => {
      expect(ResourceName).toBe(ARN);
      return { TagList: tags };
    },
    AddTagsToResource: ({ Tags }) => void (tags = [...tags, ...Tags]),
    RemoveTagsFromResource: ({ TagKeys }) =>
      void (tags = tags.filter(({ Key }) => !TagKeys.includes(Key))),
  };

  beforeEach(() => {
    group = undefined;
    refuseModify = false;
    inUse = false;
    fake = fakeDeploys(service, client, answers, [Group]);
  });
  afterEach(() => fake.close());

  const declare =
    (config: object = {}) =>
    () =>
      void new (Group as any)("group", {
        config: {
          [Name]: "shop",
          DBParameterGroupFamily: "family1",
          Description: "Shop",
          ...config,
        },
      });
  const deploy = (config?: object) => fake.deploy(declare(config));

  it("creates a group, and then only changes what differs", async () => {
    await deploy({
      Parameters: [
        { ParameterName: "audit", ParameterValue: "on" },
        { ParameterName: "timeout", ParameterValue: "1000" },
      ],
      Tags: { team: "shop" },
    });
    expect(fake.writes).toEqual([
      [
        call("Create"),
        {
          [Name]: "shop",
          DBParameterGroupFamily: "family1",
          Description: "Shop",
          Tags: [{ Key: "team", Value: "shop" }],
        },
      ],
      [
        call("Modify"),
        {
          [Name]: "shop",
          Parameters: [
            {
              ParameterName: "audit",
              ParameterValue: "on",
              ApplyMethod: "immediate",
            },
            {
              ParameterName: "timeout",
              ParameterValue: "1000",
              ApplyMethod: "pending-reboot",
            },
          ],
        },
      ],
    ]);

    fake.writes.length = 0;
    await deploy({
      Parameters: [{ ParameterName: "audit", ParameterValue: "on" }],
      Tags: { owner: "web" },
    });
    expect(fake.writes).toEqual([
      [
        call("Reset"),
        {
          [Name]: "shop",
          ...resetFlag,
          Parameters: [
            { ParameterName: "timeout", ApplyMethod: "pending-reboot" },
          ],
        },
      ],
      ["RemoveTagsFromResource", { ResourceName: ARN, TagKeys: ["team"] }],
      [
        "AddTagsToResource",
        { ResourceName: ARN, Tags: [{ Key: "owner", Value: "web" }] },
      ],
    ]);
  });

  it.each(["user", "customer"])(
    "resets what someone else set, when AWS calls them %s",
    async (Source) => {
      await deploy();
      Object.assign(group!.get("streams")!, { ParameterValue: "1", Source });
      fake.writes.length = 0;
      await fake.deployWithDrift(declare());
      expect(fake.calls()).toEqual([call("Reset")]);
      expect(group!.get("streams")).toEqual(defaults[2]);
    },
  );

  it("deletes a new group whose parameters are refused", async () => {
    refuseModify = true;
    await expect(
      deploy({ Parameters: [{ ParameterName: "audit", ParameterValue: "x" }] }),
    ).rejects.toThrow("InvalidParameterValue");
    expect(group).toBeUndefined();
  });

  it("doesn't take over, change or delete a group that has the name", async () => {
    group = new Map();
    await expect(deploy()).rejects.toThrow("already exists");
    await fake.destroy();
    expect(fake.writes).toEqual([]);
  });

  it("refuses to replace a group", async () => {
    await deploy();
    fake.writes.length = 0;
    for (const change of [
      { [Name]: "web" },
      { DBParameterGroupFamily: "family2" },
      { Description: "Web" },
    ]) {
      await expect(deploy(change)).rejects.toThrow(
        `can't change ${Object.keys(change)[0]} of a`,
      );
    }
    expect(fake.writes).toEqual([]);
  });

  it("keeps a group that a database uses", async () => {
    await deploy();
    inUse = true;
    await expect(fake.destroy()).rejects.toThrow("to another group first");
    inUse = false;
    await fake.destroy();
    expect(group).toBeUndefined();
  });
});
