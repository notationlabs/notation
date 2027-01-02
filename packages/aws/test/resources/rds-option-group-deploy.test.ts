import { beforeEach, expect, it } from "vitest";
import { RDSOptionGroup, type RDSOption } from "src/resources/rds";
import { arnOf, rdsDeploys, refusal } from "./rds-deploy";

type Setting = {
  Name: string;
  Value?: string;
  DefaultValue?: string;
  IsModifiable?: boolean;
};
type LiveOption = {
  OptionName: string;
  Port?: number;
  OptionVersion?: string;
  OptionSettings: Setting[];
  VpcSecurityGroupMemberships?: { VpcSecurityGroupId: string }[];
};

// As RDS returns them. Some settings have no default.
const SETTINGS: Record<string, Setting[]> = {
  MARIADB_AUDIT_PLUGIN: [
    { Name: "SERVER_AUDIT_EVENTS", DefaultValue: "CONNECT,QUERY" },
    { Name: "SERVER_AUDIT_FILE_ROTATIONS" },
    { Name: "SERVER_AUDIT_LOGGING", DefaultValue: "ON" },
  ],
  MEMCACHED: [{ Name: "BACKLOG_QUEUE_LIMIT", DefaultValue: "1024" }],
  OEM_AGENT: [{ Name: "OMS_HOST" }, { Name: "AGENT_REGISTRATION_PASSWORD" }],
};

const groups = new Map<string, LiveOption[]>();
let inUse: boolean;
let refuseNext: string | undefined;

const find = (name: string) => {
  const found = groups.get(name);
  if (!found) throw refusal("OptionGroupNotFoundFault", 404);
  return found;
};

const rds = rdsDeploys(() => ({
  CreateOptionGroup({ OptionGroupName, Tags = [] }) {
    if (groups.has(OptionGroupName)) {
      throw refusal("OptionGroupAlreadyExistsFault");
    }
    groups.set(OptionGroupName, []);
    rds.tags.set(arnOf("og", OptionGroupName), Tags);
  },
  DescribeOptionGroups: ({ OptionGroupName }) => ({
    OptionGroupsList: [
      {
        OptionGroupName,
        OptionGroupArn: arnOf("og", OptionGroupName),
        Options: find(OptionGroupName),
      },
    ],
  }),
  ModifyOptionGroup({
    OptionGroupName,
    OptionsToInclude = [],
    OptionsToRemove = [],
  }) {
    if (refuseNext) {
      const code = refuseNext;
      refuseNext = undefined;
      throw refusal(code);
    }
    const live = find(OptionGroupName).filter(
      ({ OptionName }) => !OptionsToRemove.includes(OptionName),
    );
    for (const option of OptionsToInclude) {
      let found = live.find(
        ({ OptionName }) => OptionName === option.OptionName,
      );
      if (!found) {
        found = { OptionName: option.OptionName, OptionSettings: [] };
        live.push(found);
      }
      // A setting that the request leaves out gets its default.
      found.OptionSettings = SETTINGS[option.OptionName]!.map((setting) => ({
        ...setting,
        Value:
          option.OptionSettings?.find(
            ({ Name }: Setting) => Name === setting.Name,
          )?.Value ?? setting.DefaultValue,
        IsModifiable: true,
      }));
      if (option.Port) found.Port = option.Port;
      if (option.VpcSecurityGroupMemberships) {
        found.VpcSecurityGroupMemberships = [
          ...option.VpcSecurityGroupMemberships,
        ]
          .reverse()
          .map((VpcSecurityGroupId) => ({ VpcSecurityGroupId }));
      }
    }
    groups.set(OptionGroupName, live);
  },
  DeleteOptionGroup({ OptionGroupName }) {
    find(OptionGroupName);
    if (inUse) throw refusal("InvalidOptionGroupStateFault");
    groups.delete(OptionGroupName);
  },
}));

beforeEach(() => {
  groups.clear();
  inUse = false;
  refuseNext = undefined;
});

type Config = NonNullable<
  ConstructorParameters<typeof RDSOptionGroup>[1]
>["config"];
const deploy = (config: Partial<Config> = {}) =>
  rds.deploy(() => {
    new RDSOptionGroup("group", {
      config: {
        OptionGroupName: "shop",
        EngineName: "mysql",
        MajorEngineVersion: "8.0",
        OptionGroupDescription: "Shop",
        ...config,
      },
    });
  });

const audit = (...OptionSettings: { Name: string; Value: string }[]) => ({
  OptionName: "MARIADB_AUDIT_PLUGIN",
  OptionSettings,
});
const events = { Name: "SERVER_AUDIT_EVENTS", Value: "CONNECT" };
const rotations = { Name: "SERVER_AUDIT_FILE_ROTATIONS", Value: "20" };
const memcached: RDSOption = {
  OptionName: "MEMCACHED",
  Port: 11_211,
  VpcSecurityGroupMemberships: ["sg-1", "sg-2"],
};

it("sends each change of the options in one request", async () => {
  await deploy({ Options: [audit(events, rotations)] });
  expect(rds.writes.slice(1)).toEqual([
    [
      "ModifyOptionGroup",
      {
        OptionGroupName: "shop",
        OptionsToInclude: [audit(events, rotations)],
        ApplyImmediately: true,
      },
    ],
  ]);

  // RDS returns the security groups in another order, and every setting.
  rds.writes = [];
  await deploy({ Options: [memcached, audit(events, rotations)] });
  expect(rds.writes).toEqual([
    [
      "ModifyOptionGroup",
      {
        OptionGroupName: "shop",
        OptionsToInclude: [memcached],
        ApplyImmediately: true,
      },
    ],
  ]);
  rds.writes = [];
  await deploy({ Options: [memcached, audit(events, rotations)] });
  expect(rds.writes).toEqual([]);

  await deploy({ Options: [audit(events)], ApplyImmediately: false });
  expect(rds.writes).toEqual([
    [
      "ModifyOptionGroup",
      {
        OptionGroupName: "shop",
        OptionsToInclude: [audit(events)],
        OptionsToRemove: ["MEMCACHED"],
        ApplyImmediately: false,
      },
    ],
  ]);
});

it("undoes what someone else changed", async () => {
  const Options = [audit(events)];
  await deploy({ Options });
  const audits = () => groups.get("shop")![0]!.OptionSettings;
  const undo = {
    OptionGroupName: "shop",
    OptionsToInclude: Options,
    ApplyImmediately: true,
  };
  rds.writes = [];

  audits()[0]!.Value = "QUERY";
  groups.get("shop")!.push({ OptionName: "MEMCACHED", OptionSettings: [] });
  await deploy({ Options });
  // A setting that config doesn't name.
  audits()[1]!.Value = "20";
  await deploy({ Options });
  expect(rds.writes).toEqual([
    ["ModifyOptionGroup", { ...undo, OptionsToRemove: ["MEMCACHED"] }],
    ["ModifyOptionGroup", undo],
  ]);
  expect(audits()[1]!.Value).toBeUndefined();
});

it("doesn't show or reset a secret that someone else set", async () => {
  const agent = (host: string) => ({
    Options: [
      {
        OptionName: "OEM_AGENT",
        OptionSettings: [{ Name: "OMS_HOST", Value: host }],
      },
    ],
  });
  await deploy(agent("one"));
  groups.get("shop")![0]!.OptionSettings[1]!.Value = "hunter2";
  rds.writes = [];
  await deploy(agent("one"));
  const error: Error = await deploy(agent("two")).catch((error) => error);
  expect(error.message).toContain(
    "would reset its setting AGENT_REGISTRATION_PASSWORD",
  );
  expect(rds.writes).toEqual([]);
  expect(
    JSON.stringify([error.message, rds.events, await rds.records()]),
  ).not.toContain("hunter2");
});

it("deletes a new group whose options are refused", async () => {
  refuseNext = "InvalidParameterValue";
  await expect(deploy({ Options: [audit(events)] })).rejects.toThrow(
    "InvalidParameterValue",
  );
  expect(groups.size).toBe(0);
});

it("doesn't take over, change or delete a group that has the name", async () => {
  groups.set("shop", []);
  await expect(deploy()).rejects.toThrow("already exists");
  await rds.destroy();
  expect(rds.writes).toEqual([]);
});

it("creates the new group before it deletes the old one", async () => {
  await deploy();
  rds.writes = [];
  await expect(deploy({ MajorEngineVersion: "8.4" })).rejects.toThrow(
    "Change OptionGroupName too",
  );
  expect(rds.writes).toEqual([]);
  await deploy({ OptionGroupName: "shop-84", MajorEngineVersion: "8.4" });
  expect(rds.calls()).toEqual(["CreateOptionGroup", "DeleteOptionGroup"]);
});

it("keeps a group that a database or a snapshot uses", async () => {
  await deploy();
  inUse = true;
  await expect(rds.destroy()).rejects.toThrow("automated snapshots expire");
  expect(groups.size).toBe(1);
});

it("refuses to remove a port that AWS doesn't say how to remove", async () => {
  await deploy({ Options: [memcached] });
  const { Port: _port, ...without } = memcached;
  rds.writes = [];
  await expect(deploy({ Options: [without] })).rejects.toThrow(
    "how to remove Port",
  );
  expect(rds.writes).toEqual([]);
});

it("refuses a setting that holds a secret, without showing it", async () => {
  const error: Error = await deploy({
    Options: [
      {
        OptionName: "OEM_AGENT",
        OptionSettings: [
          { Name: "AGENT_REGISTRATION_PASSWORD", Value: "hunter2" },
        ],
      },
    ],
  }).catch((error) => error);
  expect(error.message).toContain("its value is a secret");
  expect(JSON.stringify([error.message, rds.events])).not.toContain("hunter2");
  expect(await rds.records()).toEqual([]);
  expect(rds.writes).toEqual([]);
});
