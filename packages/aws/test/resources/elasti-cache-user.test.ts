import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { sources } from "@notation/std/resources";
import {
  ElastiCacheUser,
  ElastiCacheUserGroup,
} from "src/resources/elasticache";
import { awsError, fakeDeploys, sdkClient } from "./fake-aws-deploy";

const PASSWORDS = ["first-password-4711", "second-password-0815"] as const;
const arnOf = (id: string) => `arn:aws:elasticache:us-west-2:1:user:${id}`;

let user: Record<string, any> | undefined;
let group: Record<string, any> | undefined;
/** The states that the next reads return before `active`. */
let states: string[];
let failures: Record<string, Error[]>;
let tags: Record<string, any[]>;
let fake: ReturnType<typeof fakeDeploys>;

const failing = (call: string) => {
  const error = failures[call]?.shift();
  if (error) throw error;
};
const liveUser = () => {
  if (!user) throw awsError("UserNotFoundFault", "No user", 404);
  return user;
};
const liveGroup = () => {
  if (!group) throw awsError("UserGroupNotFoundFault", "No group", 404);
  return group;
};
/** Takes the next state, and removes the subject at `gone`. */
const nextStatus = (remove: () => void) => {
  const Status = states.shift() ?? "active";
  if (Status === "gone") remove();
  return Status;
};
const authenticate = ({ Type, Passwords }: any) => ({
  secrets: Passwords,
  Authentication: {
    Type: Type === "no-password-required" ? "no-password" : Type,
    ...(Passwords && { PasswordCount: Passwords.length }),
  },
});

beforeEach(() => {
  user = undefined;
  group = undefined;
  states = [];
  failures = {};
  tags = {};
  fake = fakeDeploys(
    sdkClient("elasticache", "ElastiCacheClient"),
    [ElastiCacheUser, ElastiCacheUserGroup],
    {
      CreateUser({ AuthenticationMode, Tags = [], ...settings }) {
        failing("CreateUser");
        user = { ...settings, ...authenticate(AuthenticationMode) };
        tags[arnOf(settings.UserId)] = Tags;
        states = ["modifying"];
        failing("CreateUser:reply");
      },
      DescribeUsers() {
        failing("DescribeUsers");
        const Status = nextStatus(() => (user = undefined));
        const { secrets: _, ...rest } = liveUser();
        return { Users: [{ ...rest, Status, ARN: arnOf(rest.UserId) }] };
      },
      ModifyUser({ UserId: _, AuthenticationMode, ...settings }) {
        failing("ModifyUser");
        Object.assign(
          liveUser(),
          settings,
          AuthenticationMode && authenticate(AuthenticationMode),
        );
        states = ["modifying", "modifying"];
      },
      DeleteUser() {
        liveUser();
        failing("DeleteUser");
        states = ["active", "deleting", "gone"];
      },
      CreateUserGroup({ Tags = [], ...settings }) {
        group = { ...settings };
        tags[arnOf(settings.UserGroupId)] = Tags;
        states = ["creating"];
      },
      DescribeUserGroups() {
        failing("DescribeUserGroups");
        const Status = nextStatus(() => (group = undefined));
        const live = liveGroup();
        return {
          UserGroups: [{ ...live, Status, ARN: arnOf(live.UserGroupId) }],
        };
      },
      ModifyUserGroup({ UserIdsToAdd = [], UserIdsToRemove = [], Engine }) {
        failing("ModifyUserGroup");
        const live = liveGroup();
        live.Engine = Engine ?? live.Engine;
        live.UserIds = [...live.UserIds, ...UserIdsToAdd].filter(
          (id: string) => !UserIdsToRemove.includes(id),
        );
        states = ["modifying"];
      },
      DeleteUserGroup() {
        liveGroup();
        failing("DeleteUserGroup");
        states = ["active", "deleting", "gone"];
      },
      ListTagsForResource: ({ ResourceName }) => ({
        TagList: tags[ResourceName],
      }),
      AddTagsToResource({ ResourceName, Tags }) {
        tags[ResourceName]!.push(...Tags);
      },
      RemoveTagsFromResource({ ResourceName, TagKeys }) {
        tags[ResourceName] = tags[ResourceName]!.filter(
          ({ Key }) => !TagKeys.includes(Key),
        );
      },
    },
  );
});

afterEach(() => fake.restore());

type Config = NonNullable<
  ConstructorParameters<typeof ElastiCacheUser>[1]
>["config"];
const base = {
  UserId: "shop-web",
  UserName: "shop-web",
  Engine: "valkey",
  AccessString: "on ~shop:* +@read",
} satisfies Partial<Config>;
const iam = {
  ...base,
  AuthenticationMode: { Type: "iam" },
} satisfies Config;

const deploy = (config: Config) =>
  fake.deploy(() => {
    new ElastiCacheUser("web", { config });
  });
/** Deploys the user with a source of each password. */
const deployPasswords = (version: string, ...passwords: string[]) =>
  fake.deploy(() => {
    const credentials = passwords.map((password, i) => {
      vi.stubEnv(`PASSWORD_${i}`, password);
      return new sources.Env(`password-${i}`, {
        config: { key: `PASSWORD_${i}`, version: `${version}-${password[0]}` },
      }).credentials.value;
    });
    new ElastiCacheUser("web", {
      config: {
        ...base,
        AuthenticationMode: { Type: "password" },
        Passwords: credentials,
      },
    });
  });
const calls = () => fake.takeWrites().map(([call]) => call);

it("creates a user, and sends only what changes", async () => {
  await deploy(iam);
  await deploy(iam);
  expect(fake.takeWrites()).toEqual([
    ["CreateUser", { ...iam, Tags: undefined }],
  ]);
  await deploy({ ...iam, AccessString: "off -@all", Tags: { team: "shop" } });
  expect(fake.takeWrites()).toEqual([
    ["ModifyUser", { UserId: "shop-web", AccessString: "off -@all" }],
    [
      "AddTagsToResource",
      expect.objectContaining({ Tags: [{ Key: "team", Value: "shop" }] }),
    ],
  ]);
  await fake.destroy();
  expect(user).toBeUndefined();
  expect(calls()).toEqual(["DeleteUser"]);
});

it("repairs the rules, but not when AWS only writes them out", async () => {
  await deploy(iam);
  calls();
  user!.AccessString = "on ~shop:* resetchannels -@all +@read";
  await deploy(iam);
  expect(calls()).toEqual([]);
  for (const wider of [
    "on ~* +@read",
    "on ~shop:* +@read +@write",
    "on ~shop:* &* +@read",
    "on ~shop:*",
    "on ~shop:* +@read -@all",
  ]) {
    user!.AccessString = wider;
    await deploy(iam);
    expect(user!.AccessString).toBe(base.AccessString);
    expect(calls()).toEqual(["ModifyUser"]);
  }
});

it("rotates passwords only when a source has a new version", async () => {
  await deployPasswords("1", PASSWORDS[0]);
  expect(user!.secrets).toEqual([PASSWORDS[0]]);
  await deployPasswords("1", PASSWORDS[0]);
  calls();
  // Both work until the old one is removed.
  await deployPasswords("1", PASSWORDS[1], PASSWORDS[0]);
  expect(user!.secrets).toEqual([PASSWORDS[1], PASSWORDS[0]]);
  // The next rotation drops the oldest one.
  await deployPasswords("1", "third-password", PASSWORDS[1]);
  expect(user!.secrets).toEqual(["third-password", PASSWORDS[1]]);
  await deployPasswords("2", "third-password");
  expect(user!.secrets).toEqual(["third-password"]);
  expect(calls()).toEqual(["ModifyUser", "ModifyUser", "ModifyUser"]);
});

it("never sends a part of the passwords", async () => {
  await deployPasswords("1", PASSWORDS[0]);
  calls();
  // The first password is unchanged at its place, so deploy has no value.
  await expect(deployPasswords("1", ...PASSWORDS)).rejects.toThrow(
    "put the new one first",
  );
  expect(calls()).toEqual([]);
  expect(user!.secrets).toEqual([PASSWORDS[0]]);
  await deployPasswords("2", ...PASSWORDS);
  expect(user!.secrets).toEqual(PASSWORDS);
});

it("repairs a user that someone opened", async () => {
  await deployPasswords("1", PASSWORDS[0]);
  calls();
  for (const change of [
    { Type: "no-password-required" },
    { Type: "password", Passwords: ["a", "b"] },
  ]) {
    Object.assign(user!, authenticate(change));
    await deployPasswords("1", PASSWORDS[0]);
    expect(user!.secrets).toEqual([PASSWORDS[0]]);
    expect(calls()).toEqual(["ModifyUser"]);
  }
});

it("keeps passwords out of the state, the events and the errors", async () => {
  const echo = (password: string) =>
    awsError("InvalidParameterValueException", `Bad password ${password}`);
  const errors: unknown[] = [];
  const keep = (error: unknown) => void errors.push(error);
  failures.CreateUser = [echo(PASSWORDS[0])];
  await deployPasswords("1", PASSWORDS[0]).catch(keep);
  await deployPasswords("1", PASSWORDS[0]);
  failures.ModifyUser = [echo(PASSWORDS[1])];
  await deployPasswords("2", ...PASSWORDS).catch(keep);
  await deployPasswords("2", ...PASSWORDS);
  expect(errors).toHaveLength(2);
  const seen = JSON.stringify([
    await fake.runtime.state.values(),
    fake.events,
    errors.map((error) => [String(error), (error as Error).stack]),
  ]);
  expect(seen).toContain("Bad password");
  for (const password of PASSWORDS) expect(seen).not.toContain(password);
});

it.each<[string, () => Partial<Config>, string]>([
  ["alone", () => ({ Passwords: [PASSWORDS[0]] }), "credential source"],
  [
    "next to a credential",
    () => {
      vi.stubEnv("PASSWORD", PASSWORDS[1]);
      const { value } = new sources.Env("password", {
        config: { key: "PASSWORD", version: "1" },
      }).credentials;
      return { Passwords: [value, PASSWORDS[0]] };
    },
    "Passwords",
  ],
  [
    "in the rules",
    () => ({ AccessString: `on >${PASSWORDS[0]} +@all` }),
    "can't set a password",
  ],
])("refuses a plain password %s", async (_, edit, message) => {
  const error = await fake
    .deploy(() => {
      new ElastiCacheUser("web", {
        config: {
          ...base,
          AuthenticationMode: { Type: "password" },
          ...edit(),
        } as Config,
      });
    })
    .catch((error: Error) => error);
  expect(String(error)).toContain(message);
  const seen = JSON.stringify([
    String(error),
    await fake.runtime.state.values(),
    fake.events,
  ]);
  expect(seen).not.toContain(PASSWORDS[0]);
  expect(calls()).toEqual([]);
});

it("refuses a credential in the rules", async () => {
  vi.stubEnv("RULES", "on +@all");
  await expect(
    fake.deploy(() => {
      const source = new sources.Env("rules", {
        config: { key: "RULES", version: "1" },
      });
      new ElastiCacheUser("web", {
        config: { ...iam, AccessString: source.credentials.value },
      });
    }),
  ).rejects.toThrow("can't take a credential");
  expect(calls()).toEqual([]);
});

it.each<[Partial<Config>, string]>([
  [{ UserName: "other" }, "equals the UserId"],
  [{ AuthenticationMode: { Type: "password" } }, "needs Passwords"],
  [{ UserId: "Shop" }, "lowercase"],
  [{ AccessString: "on nopass +@all" }, "can't set a password"],
  [{ AccessString: "reset on +@all" }, "can't set a password"],
])("refuses settings that don't work: %#", async (edit, message) => {
  await expect(deploy({ ...iam, ...edit })).rejects.toThrow(message);
  expect(calls()).toEqual([]);
});

it("refuses a new user name or an older engine", async () => {
  await deploy({
    ...iam,
    AuthenticationMode: { Type: "no-password-required" },
  });
  calls();
  const open = { ...iam, AuthenticationMode: { Type: "no-password-required" } };
  await expect(
    deploy({ ...open, UserName: "other" } as Config),
  ).rejects.toThrow("can't change the UserName");
  await expect(deploy({ ...open, Engine: "redis" } as Config)).rejects.toThrow(
    "from valkey back to redis",
  );
  expect(calls()).toEqual([]);
});

it("doesn't take over or delete the user of someone else", async () => {
  user = { UserId: "shop-web" };
  await expect(deploy(iam)).rejects.toThrow("Refusing to take over");
  await fake.destroy();
  user = undefined;
  failures.CreateUser = [awsError("UserAlreadyExistsFault", "Exists")];
  await expect(deploy(iam)).rejects.toThrow("Exists");
  failures["CreateUser:reply"] = [awsError("InternalFailure", "", 500)];
  await expect(deploy(iam)).rejects.toThrow();
  await expect(deploy(iam)).rejects.toThrow("Refusing to take over");
  await expect(fake.destroy()).rejects.toThrow("Cannot confirm");
  expect(user).toBeDefined();
  expect(calls()).toEqual(["CreateUser", "CreateUser"]);
});

it("doesn't take a missing service role for a missing user", async () => {
  await deploy(iam);
  calls();
  const noRole = () => awsError("ServiceLinkedRoleNotFoundFault", "No role");
  failures.DescribeUsers = [noRole()];
  await expect(deploy(iam)).rejects.toThrow("No role");
  failures.DeleteUser = [noRole()];
  await expect(fake.destroy()).rejects.toThrow("No role");
  expect(calls()).toEqual(["DeleteUser"]);
  expect(await fake.runtime.state.values()).toHaveLength(1);
});

it("waits for a busy user, and says why a default user stays", async () => {
  await deploy(iam);
  failures.ModifyUser = [awsError("InvalidUserStateFault", "Busy")];
  await deploy({ ...iam, AccessString: "on +@all" });
  expect(user!.AccessString).toBe("on +@all");
  failures.DeleteUser = [awsError("DefaultUserAssociatedToUserGroupFault")];
  await expect(fake.destroy()).rejects.toThrow("default user of a user group");
  await fake.destroy();
  expect(user).toBeUndefined();
});

const team = {
  UserGroupId: "shop",
  Engine: "redis" as "redis" | "valkey",
  UserIds: ["shop-default", "web"],
};
const deployGroup = (config = team) =>
  fake.deploy(() => {
    new ElastiCacheUserGroup("shop", { config });
  });

it("changes the users of a group by their difference", async () => {
  await deployGroup();
  group!.UserIds.reverse();
  await deployGroup();
  expect(calls()).toEqual(["CreateUserGroup"]);
  group!.UserIds.push("stranger");
  await deployGroup({
    ...team,
    Engine: "valkey",
    UserIds: ["new-default", "web"],
  });
  expect(fake.takeWrites()).toEqual([
    [
      "ModifyUserGroup",
      {
        UserGroupId: "shop",
        Engine: "valkey",
        UserIdsToAdd: ["new-default"],
        UserIdsToRemove: ["shop-default", "stranger"],
      },
    ],
  ]);
  await expect(deployGroup()).rejects.toThrow("from valkey back to redis");
  await expect(
    deployGroup({ ...team, Engine: "valkey", UserIds: ["web", "web"] }),
  ).rejects.toThrow("at most once");
});

it("deletes only its own group, and none that a cache uses", async () => {
  group = { UserGroupId: "shop", UserIds: [] };
  await expect(deployGroup()).rejects.toThrow("Refusing to take over");
  group = undefined;
  await deployGroup();
  calls();
  group!.ServerlessCaches = ["sessions"];
  await expect(fake.destroy()).rejects.toThrow("The caches sessions use");
  expect(calls()).toEqual([]);

  // The list still names the cache for a moment.
  const destroyed = fake.destroy();
  await new Promise((resolve) => setImmediate(resolve));
  group!.ServerlessCaches = [];
  await destroyed;
  expect(group).toBeUndefined();
  expect(calls()).toEqual(["DeleteUserGroup"]);
});

it("doesn't take a missing service role for a missing group", async () => {
  await deployGroup();
  calls();
  failures.DescribeUserGroups = [
    awsError("ServiceLinkedRoleNotFoundFault", "No role"),
  ];
  await expect(deployGroup()).rejects.toThrow("No role");
  expect(calls()).toEqual([]);
});
