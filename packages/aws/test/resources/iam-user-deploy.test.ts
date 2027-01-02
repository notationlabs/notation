import { readdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import * as v from "valibot";
import { beforeEach, describe, expect, it } from "vitest";
import { resource } from "@notation/resource";
import {
  IAMAccessKey,
  IAMRole,
  IAMRolePolicy,
  IAMUser,
  IAMUserPolicy,
} from "src/resources/iam";
import { refusal, useFakeAws } from "../fake-aws";

const require = createRequire(import.meta.url);
const { IAMClient } = createRequire(
  require.resolve("@notation/blueprints-aws-iam"),
)("@aws-sdk/client-iam");

type Key = { AccessKeyId: string; Status: string };
type FakeUser = {
  Path: string;
  UserId: string;
  boundary?: string;
  Tags: { Key: string; Value: string }[];
  policies: Map<string, string>;
  keys: Key[];
};

const SECRET = "wJalrXUtnFEMI/K7MDENG+bPxRfiCYEXAMPLEKEY";
let users: Map<string, FakeUser>;
let role: { RoleName: string; Path: string } | undefined;
let rolePolicies: Map<string, string>;
/** Runs after a call has applied, to lose its answer. */
let afterwards: Record<string, () => void>;
/** What the resource that takes the secret received. */
let received: (string | undefined)[];

const noSuch = () => refusal("NoSuchEntityException", 404);
const userOf = (name: string) => {
  const found = users.get(name);
  if (!found) throw noSuch();
  return found;
};
const newUser = (input: Partial<FakeUser> = {}): FakeUser => ({
  Path: "/",
  UserId: `AIDA${users.size}`,
  Tags: [],
  policies: new Map(),
  keys: [],
  ...input,
});

const inline = (policies: (input: any) => Map<string, string>) => ({
  Get(input: any) {
    const document = policies(input).get(input.PolicyName);
    if (document === undefined) throw noSuch();
    // IAM returns the document URL-encoded. This one is also indented, as one
    // that was written in the console is.
    const indented = JSON.stringify(JSON.parse(document), null, 2);
    return { ...input, PolicyDocument: encodeURIComponent(indented) };
  },
  Put(input: any) {
    policies(input).set(input.PolicyName, input.PolicyDocument);
  },
  Delete(input: any) {
    if (!policies(input).delete(input.PolicyName)) throw noSuch();
  },
});
const ofUser = inline(({ UserName }) => userOf(UserName).policies);
const ofRole = inline(() => rolePolicies);

const answers: Record<string, (input: any) => unknown> = {
  CreateUser({ UserName, Path, PermissionsBoundary, Tags }) {
    if (users.has(UserName)) throw refusal("EntityAlreadyExistsException", 409);
    users.set(
      UserName,
      newUser({ Path, boundary: PermissionsBoundary, Tags: Tags ?? [] }),
    );
  },
  GetUser({ UserName }) {
    const { Path, UserId, boundary, Tags } = userOf(UserName);
    return {
      User: {
        UserName,
        UserId,
        Path,
        Tags,
        Arn: `arn:aws:iam::123456789012:user${Path}${UserName}`,
        ...(boundary && {
          PermissionsBoundary: { PermissionsBoundaryArn: boundary },
        }),
      },
    };
  },
  UpdateUser({ UserName, NewPath }) {
    userOf(UserName).Path = NewPath;
  },
  PutUserPermissionsBoundary({ UserName, PermissionsBoundary }) {
    userOf(UserName).boundary = PermissionsBoundary;
  },
  DeleteUserPermissionsBoundary({ UserName }) {
    const user = userOf(UserName);
    if (!user.boundary) throw noSuch();
    user.boundary = undefined;
  },
  TagUser({ UserName, Tags }) {
    const user = userOf(UserName);
    const names = Tags.map((tag: { Key: string }) => tag.Key);
    user.Tags = user.Tags.filter(({ Key }) => !names.includes(Key));
    user.Tags.push(...Tags);
  },
  UntagUser({ UserName, TagKeys }) {
    const user = userOf(UserName);
    user.Tags = user.Tags.filter(({ Key }) => !TagKeys.includes(Key));
  },
  DeleteUser({ UserName }) {
    const { policies, keys } = userOf(UserName);
    if (policies.size > 0 || keys.length > 0) {
      throw refusal("DeleteConflictException", 409, "Cannot delete entity");
    }
    users.delete(UserName);
  },
  GetUserPolicy: ofUser.Get,
  PutUserPolicy: ofUser.Put,
  DeleteUserPolicy: ofUser.Delete,
  CreateRole(input) {
    role = input;
  },
  GetRole({ RoleName }) {
    if (!role) {
      throw refusal(
        "NoSuchEntityException",
        404,
        `The role with name ${RoleName} cannot be found.`,
      );
    }
    return { Role: role };
  },
  DeleteRole() {
    if (rolePolicies.size > 0) {
      throw refusal("DeleteConflictException", 409, "Cannot delete entity");
    }
    role = undefined;
  },
  GetRolePolicy: ofRole.Get,
  PutRolePolicy: ofRole.Put,
  DeleteRolePolicy: ofRole.Delete,
  CreateAccessKey({ UserName }) {
    const { keys } = userOf(UserName);
    const key = { AccessKeyId: `AKIA${keys.length}`, Status: "Active" };
    keys.push(key);
    return { AccessKey: { ...key, UserName, SecretAccessKey: SECRET } };
  },
  // One key on each page.
  ListAccessKeys({ UserName, Marker = "0" }) {
    const { keys } = userOf(UserName);
    const next = Number(Marker) + 1;
    return {
      AccessKeyMetadata: keys.slice(next - 1, next),
      IsTruncated: next < keys.length,
      ...(next < keys.length && { Marker: String(next) }),
    };
  },
  UpdateAccessKey({ UserName, AccessKeyId, Status }) {
    const key = userOf(UserName).keys.find(
      (entry) => entry.AccessKeyId === AccessKeyId,
    );
    if (!key) throw noSuch();
    key.Status = Status;
  },
  DeleteAccessKey({ UserName, AccessKeyId }) {
    const user = userOf(UserName);
    const left = user.keys.filter((key) => key.AccessKeyId !== AccessKeyId);
    if (left.length === user.keys.length) throw noSuch();
    user.keys = left;
  },
};

// Stands in for any resource that stores the secret, such as a parameter.
const Store = resource<{
  Key: { Name: string };
  CreateParams: { Name: string; Value: string };
  UpdateParams: { Value: string };
  ReadResult: {};
}>({ type: "test/app/Store", provider: "test", deletes: false })
  .defineSchema({
    Name: {
      propertyType: "param",
      presence: "required",
      primaryKey: true,
      immutable: true,
      value: v.string(),
    },
    Value: {
      propertyType: "param",
      presence: "required",
      sensitive: true,
      value: v.string(),
    },
  } as const)
  .defineOperations({
    create: async ({ Value }) => void received.push(Value),
    update: async (_key, _patch, { Value }) => void received.push(Value),
    delete: async () => {},
  });

const aws = useFakeAws({
  client: IAMClient,
  classes: [
    IAMAccessKey,
    IAMRole,
    IAMRolePolicy,
    IAMUser,
    IAMUserPolicy,
    Store,
  ],
  answers: new Proxy(answers, {
    get: (target, name: string) =>
      target[name] &&
      ((input: any) => {
        const answer = target[name]!(input);
        afterwards[name]?.();
        return answer;
      }),
  }),
});

beforeEach(() => {
  users = new Map();
  role = undefined;
  rolePolicies = new Map();
  afterwards = {};
  received = [];
});

const allow = (...Action: string[]) => ({
  Version: "2012-10-17" as const,
  Statement: [{ Effect: "Allow" as const, Action, Resource: "*" }],
});
const loseAnswer = () => {
  throw refusal("ServiceFailureException", 500);
};

describe("IAMUser", () => {
  type Config = NonNullable<ConstructorParameters<typeof IAMUser>[1]>["config"];
  const deploy = (config: Partial<Config> = {}) =>
    aws.deploy(() => {
      new IAMUser("ci", { config: { UserName: "ci", ...config } });
    });
  const boundary = "arn:aws:iam::aws:policy/ReadOnlyAccess";

  it("makes only the calls that a change needs", async () => {
    await deploy({
      Path: "/ci/",
      PermissionsBoundary: boundary,
      Tags: { team: "shop", stage: "dev" },
    });
    await deploy({
      Path: "/ci/",
      PermissionsBoundary: boundary,
      Tags: { team: "shop", stage: "dev" },
    });
    expect(aws.writes()).toEqual(["CreateUser"]);
    aws.calls = [];
    // What config no longer sets gets the value of a new user.
    await deploy({ Tags: { team: "web" } });
    expect(aws.writes()).toEqual([
      "DeleteUserPermissionsBoundary",
      "UpdateUser",
      "UntagUser",
      "TagUser",
    ]);
    expect(users.get("ci")).toMatchObject({
      Path: "/",
      boundary: undefined,
      Tags: [{ Key: "team", Value: "web" }],
    });
  });

  it("removes a boundary and keeps the tags of AWS", async () => {
    await deploy();
    const user = users.get("ci")!;
    user.boundary = boundary;
    user.Tags = [{ Key: "aws:created", Value: "x" }];
    await deploy();
    expect(user.boundary).toBeUndefined();
    expect(user.Tags).toHaveLength(1);
  });

  it("doesn't take over or delete a user that has the name", async () => {
    users.set("ci", newUser());
    await expect(deploy()).rejects.toThrow("EntityAlreadyExists");
    await aws.destroy();
    expect(aws.writes()).toEqual(["CreateUser"]);
  });

  it("doesn't take over the user of an interrupted create", async () => {
    afterwards.CreateUser = loseAnswer;
    await expect(deploy()).rejects.toThrow();
    afterwards = {};
    await expect(deploy()).rejects.toThrow();
    expect(users.size).toBe(1);
    expect(aws.writes()).not.toContain("DeleteUser");
  });

  it("refuses a rename, and never deletes what else a user has", async () => {
    await deploy();
    await expect(deploy({ UserName: "cd" })).rejects.toThrow("doesn't rename");
    users.get("ci")!.policies.set("theirs", "{}");
    await expect(aws.destroy()).rejects.toThrow("Delete the password");
    expect(users.get("ci")!.policies.size).toBe(1);
  });
});

describe.each([
  {
    Policy: "IAMUserPolicy",
    kind: "User",
    declare: (PolicyName: string, action: string) =>
      new IAMUserPolicy("policy", {
        config: {
          UserName: "ci",
          PolicyName,
          PolicyDocument: allow(action),
        },
      }),
    live: () => users.get("ci")!.policies,
  },
  {
    Policy: "IAMRolePolicy",
    kind: "Role",
    declare: (PolicyName: string, action: string) =>
      new IAMRolePolicy("policy", {
        config: {
          RoleName: "ci",
          PolicyName,
          PolicyDocument: allow(action),
        },
      }),
    live: () => rolePolicies,
  },
])("$Policy", ({ kind, declare, live }) => {
  beforeEach(() => void users.set("ci", newUser()));
  const put = `Put${kind}Policy`;
  const deploy = (name = "read", action = "s3:GetObject") =>
    aws.deploy(() => void declare(name, action));

  it("ignores the indents of IAM's answer, and repairs drift", async () => {
    await deploy();
    await deploy();
    expect(aws.writes()).toEqual([put]);
    live().set("read", JSON.stringify(allow("*")));
    await deploy();
    expect(JSON.parse(live().get("read")!)).toEqual(allow("s3:GetObject"));
  });

  it("refuses a policy that it didn't create, and keeps it", async () => {
    const theirs = JSON.stringify(allow("*"));
    live().set("read", theirs);
    await expect(deploy()).rejects.toThrow("already has an inline policy");
    await aws.destroy();
    expect(aws.writes()).toEqual([]);
    expect(live().get("read")).toBe(theirs);
  });

  it("doesn't take over the policy of an interrupted create", async () => {
    afterwards[put] = loseAnswer;
    await expect(deploy()).rejects.toThrow();
    afterwards = {};
    await expect(deploy()).rejects.toThrow();
    expect(aws.writes()).toEqual([put]);
  });

  it("writes a renamed policy before it deletes the old one", async () => {
    await deploy();
    answers[put] = () => {
      throw refusal("LimitExceededException", 409);
    };
    await expect(deploy("write", "s3:PutObject")).rejects.toThrow("Limit");
    expect([...live().keys()]).toEqual(["read"]);

    answers[put] = kind === "User" ? ofUser.Put : ofRole.Put;
    aws.calls = [];
    await deploy("write", "s3:PutObject");
    expect(aws.writes()).toEqual([put, `Delete${kind}Policy`]);
    expect([...live().keys()]).toEqual(["write"]);
  });
});

it("refuses to replace an IAMRole, and deletes its policy first", async () => {
  const deploy = (Path: string) =>
    aws.deploy(() => {
      const ci = new IAMRole("role", {
        config: { RoleName: "ci", Path, AssumeRolePolicyDocument: "{}" },
      });
      new IAMRolePolicy("policy", {
        config: {
          RoleName: ci.outputRef("RoleName"),
          PolicyName: "read",
          PolicyDocument: allow("s3:GetObject"),
        },
      });
    });
  await deploy("/");
  aws.calls = [];
  await expect(deploy("/ci/")).rejects.toThrow("Replacing this IAMRole");
  expect(aws.writes()).toEqual([]);
  // IAM refuses to delete a role that still has a policy.
  await aws.destroy();
  expect(aws.writes()).toEqual(["DeleteRolePolicy", "DeleteRole"]);
  expect(role).toBeUndefined();
});

describe("IAMAccessKey", () => {
  type Status = "Active" | "Inactive";
  const declare = (options: { Status?: Status; stores?: string[] } = {}) => {
    const user = new IAMUser("ci", { config: { UserName: "ci" } });
    const key = new IAMAccessKey("key", {
      config: {
        UserName: user.outputRef("UserName"),
        ...(options.Status && { Status: options.Status }),
      },
    });
    for (const Name of options.stores ?? []) {
      new Store(Name, {
        config: { Name, Value: key.credentials.SecretAccessKey },
      });
    }
  };
  const deploy = (options?: Parameters<typeof declare>[0]) =>
    aws.deploy(() => declare(options));
  const keys = () => users.get("ci")!.keys;
  const written = () =>
    readdirSync(aws.dir)
      .map((file) => readFileSync(join(aws.dir, file), "latin1"))
      .join("\n") + JSON.stringify(aws.events);

  it("gives the secret to another resource, and writes it nowhere", async () => {
    const plan = await aws.plan(() => declare({ stores: ["one"] }));
    expect(JSON.stringify(plan)).not.toContain(SECRET);
    await deploy({ stores: ["one"] });
    expect(received).toEqual([SECRET]);
    await deploy({ stores: ["one"] });
    expect(received).toEqual([SECRET]);
    expect(keys()).toHaveLength(1);
    expect(written()).toContain("AKIA0");
    expect(written()).not.toContain(SECRET);

    await aws.destroy();
    expect(users.size).toBe(0);
    expect(written()).not.toContain(SECRET);
  });

  it("removes the secret from the error of the resource that takes it", async () => {
    received.push = (value) => {
      throw new Error(`Refused ${value}`);
    };
    const error = await deploy({ stores: ["one"] }).catch((error) => error);
    expect(String(error.message)).toContain("Refused");
    expect(JSON.stringify([error.message, error.stack])).not.toContain(SECRET);
    expect(written()).not.toContain(SECRET);
  });

  it("says what to do when a later deploy needs the secret", async () => {
    await deploy({ stores: ["one"] });
    await expect(deploy({ stores: ["one", "two"] })).rejects.toThrow(
      "declare another IAMAccessKey with a new ID",
    );
    expect(keys()).toHaveLength(1);
    expect(received).toEqual([SECRET]);
  });

  it("names the user when it doesn't know if IAM made a key", async () => {
    afterwards.CreateAccessKey = loseAnswer;
    await expect(deploy()).rejects.toThrow(
      "If IAM created an access key for the user ci, its secret is lost",
    );
    // That key can be someone else's, so deploy keeps it.
    afterwards = {};
    await deploy();
    expect(keys()).toHaveLength(2);
    await expect(aws.destroy()).rejects.toThrow("Delete the password");
    expect(keys().map((key) => key.AccessKeyId)).toEqual(["AKIA0"]);
  });

  it("changes the status only when config sets it", async () => {
    await deploy();
    keys()[0]!.Status = "Inactive";
    await deploy();
    expect(keys()[0]!.Status).toBe("Inactive");
    await deploy({ Status: "Active" });
    expect(keys()[0]!.Status).toBe("Active");
    await deploy({ Status: "Inactive" });
    expect(keys()[0]!.Status).toBe("Inactive");
  });

  it("doesn't make an active key for an inactive one that is gone", async () => {
    await deploy();
    await deploy({ Status: "Inactive" });
    users.get("ci")!.keys = [];
    await expect(deploy({ Status: "Inactive" })).rejects.toThrow(
      "remove it from your code",
    );
    expect(keys()).toEqual([]);
  });

  it("doesn't activate an expired key", async () => {
    await deploy({ Status: "Active" });
    keys()[0]!.Status = "Expired";
    await expect(deploy({ Status: "Active" })).rejects.toThrow("as Expired");
    expect(aws.writes()).not.toContain("UpdateAccessKey");
  });
});
