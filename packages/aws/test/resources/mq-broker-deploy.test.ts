import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { sources } from "@notation/std/resources";
import { MQBroker } from "src/resources/mq";
import { fakeDeploys, refusal } from "./fake-deploy";

vi.mock("src/resources/utils/wait", async (original) =>
  (await import("./short-waits")).shortWaits(original),
);

type Live = Record<string, any>;
type Config = NonNullable<ConstructorParameters<typeof MQBroker>[1]>["config"];

const ID = "b-1234";
const ARN = `arn:aws:mq:us-east-1:123456789012:broker:shop:${ID}`;

let broker: Live | undefined;
/** The user that the broker started with. */
let user: Live;
/** The states of the next reads. */
let states: string[];
let endsAs: string;
let errors: Record<string, Error[]>;
let fake: ReturnType<typeof fakeDeploys>;

const failing = (call: string) => {
  const error = errors[call]?.shift();
  if (error) throw error;
};
const withoutPassword = (metadata: Live | undefined) => {
  if (!metadata) return undefined;
  const { ServiceAccountPassword: _password, ...rest } = metadata;
  return rest;
};

beforeEach(() => {
  broker = undefined;
  user = { Username: "admin", ConsoleAccess: false, Groups: [] };
  states = [];
  endsAs = "RUNNING";
  errors = {};
  fake = fakeDeploys(
    "mq",
    "MqClient",
    {
      ListBrokers: ({ NextToken }) =>
        NextToken
          ? { BrokerSummaries: broker ? [broker] : [] }
          : { BrokerSummaries: [{ BrokerName: "other" }], NextToken: "2" },
      CreateBroker({
        Users = [],
        Configuration,
        LdapServerMetadata,
        Logs,
        Tags = {},
        CreatorRequestId: _id,
        ...settings
      }) {
        failing("CreateBroker");
        broker = {
          EngineVersion: "5.18",
          ...settings,
          BrokerId: ID,
          BrokerArn: ARN,
          Configurations: { Current: Configuration },
          LdapServerMetadata: withoutPassword(LdapServerMetadata),
          Logs: { General: false, Audit: false, ...Logs },
          Users: Users.map(({ Username }: Live) => ({ Username })),
          Tags,
          BrokerInstances: [{ ConsoleURL: "https://console", Endpoints: [] }],
          MaintenanceWindowStartTime: settings.MaintenanceWindowStartTime ?? {
            DayOfWeek: "MONDAY",
            TimeOfDay: "03:00",
            TimeZone: "UTC",
          },
        };
        states = ["CREATION_IN_PROGRESS", "CREATION_IN_PROGRESS", endsAs];
        return { BrokerId: ID, BrokerArn: ARN };
      },
      DescribeBroker() {
        const state = states.shift();
        if (state === "GONE") broker = undefined;
        if (!broker) throw refusal("NotFoundException", 404);
        if (state) broker.BrokerState = state;
        return broker;
      },
      // Most changes wait for a restart of the broker.
      UpdateBroker({ BrokerId: _id, ...input }) {
        failing("UpdateBroker");
        const pending: Live = {
          HostInstanceType: "PendingHostInstanceType",
          EngineVersion: "PendingEngineVersion",
          AuthenticationStrategy: "PendingAuthenticationStrategy",
          StorageSize: "PendingStorageSize",
        };
        for (const [name, value] of Object.entries(input)) {
          if (name === "Configuration") broker!.Configurations.Pending = value;
          else if (name === "Logs") broker!.Logs.Pending = value;
          else if (name === "LdapServerMetadata") {
            broker!.PendingLdapServerMetadata = withoutPassword(value as Live);
          } else broker![pending[name] ?? name] = value;
        }
      },
      DescribeUser: () => ({ BrokerId: ID, ...user }),
      UpdateUser: () => failing("UpdateUser"),
      CreateTags: ({ Tags }) => void Object.assign(broker!.Tags, Tags),
      DeleteTags({ TagKeys }) {
        for (const key of TagKeys) delete broker!.Tags[key];
      },
      DeleteBroker() {
        failing("DeleteBroker");
        states = ["DELETION_IN_PROGRESS", "DELETION_IN_PROGRESS", "GONE"];
      },
    },
    [MQBroker],
  );
});

afterEach(() => fake.close());

const base = {
  BrokerName: "shop",
  EngineType: "ACTIVEMQ",
  DeploymentMode: "SINGLE_INSTANCE",
  HostInstanceType: "mq.m5.large",
  PubliclyAccessible: false,
};
const rabbit = { ...base, EngineType: "RABBITMQ" };
const declare =
  (config: object = base) =>
  () =>
    void new MQBroker("broker", { config: config as Config });
/** Deploys with passwords of the given versions. */
const deploy = (config: object, passwords: Record<string, string> = {}) =>
  fake.deploy(() => {
    const credentials = Object.entries(passwords).map(([name, version]) => {
      vi.stubEnv(name, `hunter-${version}`);
      const source = new sources.Env(name, { config: { key: name, version } });
      return [name, source.credentials.value];
    });
    declare({ ...config, ...Object.fromEntries(credentials) })();
  });
const taken = () => fake.writes.splice(0);
const everything = async () =>
  `${fake.reported()}${JSON.stringify(await fake.record("broker"))}`;

const directory = {
  Hosts: ["ldap.example.com"],
  RoleBase: "ou=roles",
  RoleSearchMatching: "(member={0})",
  ServiceAccountUsername: "cn=mq",
  UserBase: "ou=users",
  UserSearchMatching: "(uid={0})",
};

it("creates a broker, waits for it, and then changes nothing", async () => {
  const config = {
    ...base,
    EngineVersion: "5.18",
    Configuration: { Id: "c-1", Revision: 2 },
    Logs: { General: true },
    Tags: { team: "shop" },
  };
  await fake.deploy(declare(config));
  expect(taken()).toEqual([
    [
      "CreateBroker",
      expect.objectContaining({
        ...config,
        AuthenticationStrategy: "SIMPLE",
        CreatorRequestId: expect.any(String),
      }),
    ],
  ]);
  expect((await fake.record("broker")).output).toMatchObject({
    BrokerId: ID,
    BrokerInstances: [{ ConsoleURL: "https://console" }],
  });
  // Amazon MQ can install a newer version.
  broker!.EngineVersion = "5.19.1";
  await fake.deployWithDrift(declare(config));
  expect(fake.writes).toEqual([]);
});

it("refuses a name that is taken, on any page", async () => {
  broker = { BrokerName: "shop" };
  await expect(fake.deploy(declare())).rejects.toThrow("already exists");
  expect(fake.writes).toEqual([]);
});

it("keeps a broker in state that AWS couldn't create", async () => {
  endsAs = "CREATION_FAILED";
  await expect(fake.deploy(declare())).rejects.toThrow("couldn't create");
  expect(await fake.record("broker")).toBeDefined();
  await expect(fake.deploy(declare())).rejects.toThrow("couldn't create");
  expect(fake.calls()).toEqual(["CreateBroker"]);
  // Once it is deleted, the next deploy creates it again.
  broker = undefined;
  endsAs = "RUNNING";
  await fake.deploy(declare());
  expect(fake.calls()).toEqual(["CreateBroker", "CreateBroker"]);
});

it("sends only what changes, and counts a pending change as made", async () => {
  await fake.deploy(declare({ ...base, Logs: { General: true } }));
  broker!.Logs.Audit = true;
  taken();
  const config = {
    ...base,
    HostInstanceType: "mq.m5.xlarge",
    EngineVersion: "5.19",
    AutoMinorVersionUpgrade: false,
    Logs: { General: false },
    Tags: { owner: "web" },
  };
  await fake.deploy(declare(config));
  expect(taken()).toEqual([
    [
      "UpdateBroker",
      {
        BrokerId: ID,
        HostInstanceType: "mq.m5.xlarge",
        EngineVersion: "5.19",
        AutoMinorVersionUpgrade: false,
        Logs: { General: false, Audit: true },
      },
    ],
    ["CreateTags", { ResourceArn: ARN, Tags: { owner: "web" } }],
  ]);
  await fake.deployWithDrift(declare(config));
  expect(fake.writes).toEqual([]);
});

it("corrects what someone else changed", async () => {
  await fake.deploy(declare());
  broker!.HostInstanceType = "mq.t3.micro";
  await fake.deployWithDrift(declare());
  expect(taken()[1]).toEqual([
    "UpdateBroker",
    { BrokerId: ID, HostInstanceType: "mq.m5.large" },
  ]);
});

it("doesn't go back to an older version", async () => {
  const config = { ...base, EngineVersion: "5.19" };
  await fake.deploy(declare(config));
  taken();
  await expect(
    fake.deploy(declare({ ...base, EngineVersion: "5.18" })),
  ).rejects.toThrow("doesn't go back to 5.18");
  expect(fake.writes).toEqual([]);
});

it("brings back the default size of the storage with 0", async () => {
  await fake.deploy(declare({ ...rabbit, StorageSize: 50 }));
  taken();
  await fake.deploy(declare(rabbit));
  expect(fake.writes).toEqual([
    ["UpdateBroker", { BrokerId: ID, StorageSize: 0 }],
  ]);
});

describe("the passwords", () => {
  const withUser = (config: object = base) => ({
    ...config,
    InitialUser: { Username: "admin" },
  });
  const withDirectory = (changes: object = {}) => ({
    ...base,
    AuthenticationStrategy: "LDAP",
    LdapServerMetadata: { ...directory, ...changes },
  });

  it("changes the password of an ActiveMQ user, and doesn't store it", async () => {
    await deploy(withUser(), { InitialUserPassword: "1" });
    expect(taken()[0]![1].Users).toEqual([
      { Username: "admin", Password: "hunter-1" },
    ]);
    await deploy(withUser(), { InitialUserPassword: "1" });
    expect(fake.writes).toEqual([]);
    await deploy(withUser(), { InitialUserPassword: "2" });
    expect(taken()).toEqual([
      [
        "UpdateUser",
        {
          BrokerId: ID,
          Username: "admin",
          ConsoleAccess: false,
          Groups: [],
          Password: "hunter-2",
        },
      ],
    ]);
    expect(await everything()).not.toContain("hunter");
  });

  it("keeps the access of the user that the config doesn't set", async () => {
    const config = withUser();
    await deploy(config, { InitialUserPassword: "1" });
    user.ConsoleAccess = true;
    user.Groups = ["old"];
    taken();
    await deploy(config, { InitialUserPassword: "2" });
    expect(taken()[0]![1]).toMatchObject({
      ConsoleAccess: true,
      Groups: ["old"],
    });
    // A change that waits for a restart.
    user.Pending = {
      ConsoleAccess: false,
      Groups: ["new"],
      PendingChange: "UPDATE",
    };
    await deploy(config, { InitialUserPassword: "3" });
    expect(taken()[0]![1]).toMatchObject({
      ConsoleAccess: false,
      Groups: ["new"],
    });
  });

  it("removes the access of the user that the config had", async () => {
    const InitialUser = { Username: "admin" };
    const access = { ConsoleAccess: true, Groups: ["shop"] };
    await deploy(
      { ...base, InitialUser: { ...InitialUser, ...access } },
      { InitialUserPassword: "1" },
    );
    Object.assign(user, access);
    taken();
    await deploy({ ...base, InitialUser }, { InitialUserPassword: "1" });
    expect(taken()[0]![1]).toMatchObject({ ConsoleAccess: false, Groups: [] });
  });

  it("refuses another password for a RabbitMQ user", async () => {
    await deploy(withUser(rabbit), { InitialUserPassword: "1" });
    taken();
    await expect(
      deploy(withUser(rabbit), { InitialUserPassword: "2" }),
    ).rejects.toThrow("can't change the password of a RabbitMQ user");
    await deploy(
      { ...withUser(rabbit), HostInstanceType: "mq.m5.xlarge" },
      { InitialUserPassword: "1" },
    );
    expect(fake.calls()).toEqual(["UpdateBroker"]);
  });

  it("sends the directory only together with its password", async () => {
    await deploy(withDirectory(), { LdapServiceAccountPassword: "1" });
    expect(taken()[0]![1].LdapServerMetadata).toEqual({
      ...directory,
      ServiceAccountPassword: "hunter-1",
    });
    await expect(
      deploy(withDirectory({ UserBase: "ou=staff" }), {
        LdapServiceAccountPassword: "1",
      }),
    ).rejects.toThrow("new `version`");
    expect(fake.writes).toEqual([]);
    await deploy(withDirectory({ UserBase: "ou=staff" }), {
      LdapServiceAccountPassword: "2",
    });
    expect(taken()).toEqual([
      [
        "UpdateBroker",
        {
          BrokerId: ID,
          LdapServerMetadata: {
            ...directory,
            UserBase: "ou=staff",
            ServiceAccountPassword: "hunter-2",
          },
        },
      ],
    ]);
    expect(await everything()).not.toContain("hunter");
  });

  it("sends back the members of the directory that someone else added", async () => {
    await deploy(withDirectory(), { LdapServiceAccountPassword: "1" });
    taken();
    const added = { RoleName: "cn", RoleSearchSubtree: true };
    Object.assign(broker!.LdapServerMetadata, added);
    await deploy(withDirectory({ UserBase: "ou=staff" }), {
      LdapServiceAccountPassword: "2",
    });
    expect(fake.writes[0]![1].LdapServerMetadata).toEqual({
      ...directory,
      ...added,
      UserBase: "ou=staff",
      ServiceAccountPassword: "hunter-2",
    });
  });

  it("restores a directory that someone else changed", async () => {
    const declareDirectory = () => {
      vi.stubEnv("LDAP", "hunter-1");
      const source = new sources.Env("ldap", {
        config: { key: "LDAP", version: "1" },
      });
      declare({
        ...withDirectory(),
        LdapServiceAccountPassword: source.credentials.value,
      })();
    };
    await fake.deploy(declareDirectory);
    taken();
    await fake.deployWithDrift(declareDirectory);
    expect(fake.writes).toEqual([]);
    broker!.LdapServerMetadata.UserBase = "ou=attackers";
    await fake.deployWithDrift(declareDirectory);
    expect(fake.writes[0]![1].LdapServerMetadata).toEqual({
      ...directory,
      ServiceAccountPassword: "hunter-1",
    });
    expect(await everything()).not.toContain("hunter");
  });

  it("refuses plain text, and a credential in another param", async () => {
    await expect(
      fake.deploy(declare({ ...withUser(), InitialUserPassword: "hunter" })),
    ).rejects.toThrow("must be a credential");
    await expect(
      fake.deploy(() => {
        const source = new sources.Env("user", { config: { key: "USER" } });
        declare({
          ...base,
          InitialUser: { Username: source.credentials.value },
        })();
      }),
    ).rejects.toThrow("take one");
    expect(fake.writes).toEqual([]);
  });

  it("refuses to add, rename or remove the initial user", async () => {
    await fake.deploy(declare());
    await expect(
      deploy(withUser(), { InitialUserPassword: "1" }),
    ).rejects.toThrow("declare an MQUser");
    await fake.destroy();
    await deploy(withUser(), { InitialUserPassword: "1" });
    taken();
    await expect(fake.deploy(declare())).rejects.toThrow("keep the user");
    await expect(
      deploy(
        { ...base, InitialUser: { Username: "root" } },
        { InitialUserPassword: "1" },
      ),
    ).rejects.toThrow("InitialUser.Username");
    expect(fake.writes).toEqual([]);
  });
});

it.each([
  ["a user without a password", { InitialUser: { Username: "admin" } }, "toge"],
  [
    "LDAP without a directory",
    { AuthenticationStrategy: "LDAP" },
    "needs Ldap",
  ],
])("refuses a config with %s", async (_name, config, message) => {
  await expect(fake.deploy(declare({ ...base, ...config }))).rejects.toThrow(
    message,
  );
  expect(fake.writes).toEqual([]);
});

it.each([
  ["name", { BrokerName: "other" }, "BrokerName only when"],
  ["engine", { EngineType: "RABBITMQ" }, "EngineType only when"],
  ["security groups", { SecurityGroups: ["sg-1"] }, "SecurityGroups only when"],
  ["access", { PubliclyAccessible: true }, "PubliclyAccessible only when"],
  ["logs", { Logs: undefined }, "remove Logs"],
])("refuses a change of the %s", async (_name, config, message) => {
  const before = { ...base, Logs: { General: true } };
  await fake.deploy(declare(before));
  taken();
  await expect(fake.deploy(declare({ ...before, ...config }))).rejects.toThrow(
    message,
  );
  expect(fake.writes).toEqual([]);
});

it("deletes the broker once, and waits until it is gone", async () => {
  await fake.deploy(declare());
  taken();
  // A broker that restarts can't be deleted yet.
  states = ["REBOOT_IN_PROGRESS", "REBOOT_IN_PROGRESS", "RUNNING"];
  await fake.destroy();
  expect(fake.calls()).toEqual(["DeleteBroker"]);
  expect(broker).toBeUndefined();
  expect(await fake.record("broker")).toBeUndefined();
});
