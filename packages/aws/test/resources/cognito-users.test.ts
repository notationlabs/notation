import { createRequire } from "node:module";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { sources } from "@notation/std/resources";
import {
  CognitoGroup,
  CognitoGroupMembership,
  CognitoManagedLoginBranding,
  CognitoUser,
} from "src/resources/cognito-identity-provider";
import { refusal, useFakeAws } from "../fake-aws";

vi.mock("src/resources/utils/wait", async (original) =>
  (await import("./short-waits")).shortWaits(original),
);

const require = createRequire(import.meta.url);
const { CognitoIdentityProviderClient } = createRequire(
  require.resolve("@notation/blueprints-aws-cognito-identity-provider"),
)("@aws-sdk/client-cognito-identity-provider");

const UserPoolId = "us-west-2_abc123";
const PASSWORD = "Correct-horse-1";

type User = {
  attributes: Record<string, string>;
  enabled: boolean;
  groups: Set<string>;
};
type Style = {
  ClientId: string;
  ManagedLoginBrandingName?: string;
  Settings?: any;
  UseCognitoProvidedValues?: boolean;
  Assets: any[];
};
let users: Map<string, User>;
let styles: Map<string, Style>;
/** The username that the pool gives a new user. */
let usernameOf: (name: string) => string;
/** The errors that the next calls throw, by name. */
let failures: Record<string, Error[]>;
/** The errors that the next calls throw after they took effect, by name. */
let lost: Record<string, Error[]>;

const shift = (errors: Record<string, Error[]>, call: string) => {
  const error = errors[call]?.shift();
  if (error) throw error;
};
// Cognito answers with 400, also when the user is missing.
const user = (name: string) => {
  const found = users.get(name);
  if (!found) throw refusal("UserNotFoundException");
  return found;
};
const style = (id: string) => {
  const found = styles.get(id);
  if (!found) throw refusal("ResourceNotFoundException");
  return found;
};
const pairs = (list: { Name: string; Value: string }[] = []) =>
  Object.fromEntries(list.map(({ Name, Value }) => [Name, Value]));
const byPlace = (list: any[]) =>
  new Map(list.map((entry) => [entry.Category + entry.ColorMode, entry]));

/** Cognito needs its own style or settings, and only settings take images. */
const checkStyle = (input: Record<string, any>) => {
  const { Settings, UseCognitoProvidedValues, Assets } = input;
  if (
    Boolean(Settings) === Boolean(UseCognitoProvidedValues) ||
    (UseCognitoProvidedValues && Assets)
  ) {
    throw refusal("InvalidParameterException");
  }
};

const aws = useFakeAws({
  client: CognitoIdentityProviderClient,
  classes: [
    CognitoGroup,
    CognitoGroupMembership,
    CognitoManagedLoginBranding,
    CognitoUser,
  ],
  answers: {
    AdminCreateUser({ Username, UserAttributes }) {
      shift(failures, "AdminCreateUser");
      const name = usernameOf(Username);
      if (users.has(name)) throw refusal("UsernameExistsException");
      users.set(name, {
        attributes: { sub: "1", ...pairs(UserAttributes) },
        enabled: true,
        groups: new Set(),
      });
      shift(lost, "AdminCreateUser");
      return { User: { Username: name } };
    },
    AdminGetUser({ Username }) {
      const { attributes, enabled } = user(Username);
      return {
        Username,
        Enabled: enabled,
        UserAttributes: Object.entries(attributes).map(([Name, Value]) => ({
          Name,
          Value,
        })),
      };
    },
    AdminUpdateUserAttributes({ Username, UserAttributes }) {
      const { attributes } = user(Username);
      const wanted = pairs(UserAttributes);
      if ("email" in wanted) attributes.email_verified = "false";
      Object.assign(attributes, wanted);
    },
    AdminDeleteUserAttributes({ Username, UserAttributeNames }) {
      for (const name of UserAttributeNames) {
        delete user(Username).attributes[name];
      }
    },
    AdminDisableUser({ Username }) {
      shift(failures, "AdminDisableUser");
      user(Username).enabled = false;
    },
    AdminEnableUser: ({ Username }) => void (user(Username).enabled = true),
    AdminDeleteUser({ Username }) {
      user(Username);
      users.delete(Username);
    },
    // Two pages, to check that each one is read.
    AdminListGroupsForUser: ({ Username, NextToken }) =>
      NextToken
        ? {
            Groups: [...user(Username).groups].map((GroupName) => ({
              GroupName,
            })),
          }
        : { Groups: [], NextToken: user(Username) && "2" },
    AdminAddUserToGroup({ Username, GroupName }) {
      user(Username).groups.add(GroupName);
      shift(lost, "AdminAddUserToGroup");
    },
    AdminRemoveUserFromGroup: ({ Username, GroupName }) =>
      void user(Username).groups.delete(GroupName),

    CreateManagedLoginBranding({ UserPoolId: _, Assets, ...input }) {
      checkStyle({ Assets, ...input });
      if ([...styles.values()].some((s) => s.ClientId === input.ClientId)) {
        throw refusal("ManagedLoginBrandingExistsException");
      }
      const ManagedLoginBrandingId = `style-${styles.size + 1}`;
      styles.set(ManagedLoginBrandingId, { ...input, Assets: Assets ?? [] });
      return { ManagedLoginBranding: { ManagedLoginBrandingId } };
    },
    DescribeManagedLoginBranding({ ManagedLoginBrandingId }) {
      const { ClientId: _, ...live } = style(ManagedLoginBrandingId);
      return { ManagedLoginBranding: { ManagedLoginBrandingId, ...live } };
    },
    // Replaces the settings, and keeps the name and the images left out.
    UpdateManagedLoginBranding(input) {
      const live = style(input.ManagedLoginBrandingId);
      checkStyle(input);
      live.Settings = input.Settings;
      live.UseCognitoProvidedValues = input.UseCognitoProvidedValues;
      live.ManagedLoginBrandingName =
        input.ManagedLoginBrandingName ?? live.ManagedLoginBrandingName;
      live.Assets = [
        ...new Map([
          ...byPlace(live.Assets),
          ...byPlace(input.Assets ?? []),
        ]).values(),
      ];
    },
    DeleteManagedLoginBranding({ ManagedLoginBrandingId }) {
      style(ManagedLoginBrandingId);
      styles.delete(ManagedLoginBrandingId);
    },
  },
});

// The reads of Cognito are also named AdminGetUser, for example.
const writes = () =>
  aws.writes().filter((name) => !/^Admin(Get|List)/.test(name));
const takeWrites = () => {
  const names = writes();
  aws.calls = [];
  return names;
};
const lastInput = (name: string) =>
  aws.calls.filter(([call]) => call === name).at(-1)?.[1];

beforeEach(() => {
  users = new Map();
  styles = new Map();
  usernameOf = (name) => name;
  failures = {};
  lost = {};
});

describe("CognitoUser", () => {
  const deploy = (config: object = {}) =>
    aws.deploy(() => {
      new CognitoUser("user", {
        config: { UserPoolId, Username: "ada", ...config },
      });
    });
  const ada = () => users.get("ada")!;

  it("creates a user, repairs drift and deletes it", async () => {
    const Attributes = { email: "ada@example.com", name: "Ada" };
    await deploy({ Attributes });
    await deploy({ Attributes });
    expect(takeWrites()).toEqual(["AdminCreateUser"]);

    ada().attributes.name = "Someone";
    ada().attributes.nickname = "theirs";
    ada().enabled = false;
    await deploy({ Attributes });
    expect(lastInput("AdminUpdateUserAttributes").UserAttributes).toEqual([
      { Name: "name", Value: "Ada" },
    ]);
    // Config doesn't set these.
    expect(ada()).toMatchObject({
      attributes: { nickname: "theirs" },
      enabled: false,
    });

    await aws.destroy();
    expect(users.size).toBe(0);
  });

  it("removes an attribute that config no longer sets", async () => {
    await deploy({ Attributes: { name: "Ada", nickname: "a" } });
    await deploy({ Attributes: { name: "Ada" } });
    expect(ada().attributes).toEqual({ sub: "1", name: "Ada" });
  });

  it("keeps a new email address verified", async () => {
    const attributes = (email: string) => ({
      Attributes: { email, email_verified: "true" },
    });
    await deploy(attributes("ada@example.com"));
    await deploy(attributes("ada@example.org"));
    expect(ada().attributes).toMatchObject({
      email: "ada@example.org",
      email_verified: "true",
    });
    takeWrites();
    await deploy(attributes("ada@example.org"));
    expect(takeWrites()).toEqual([]);
  });

  it("keeps the generated username of a pool that signs in by email", async () => {
    usernameOf = () => "generated-id";
    const config = { Username: "ada@example.com" };
    await deploy(config);
    await deploy(config);
    expect(takeWrites()).toEqual(["AdminCreateUser"]);
    await aws.destroy();
    expect(lastInput("AdminDeleteUser").Username).toBe("generated-id");
  });

  it("refuses a user that exists, and keeps them", async () => {
    users.set("ada", { attributes: {}, enabled: true, groups: new Set() });
    await expect(deploy()).rejects.toThrow("already has the user ada");
    await aws.destroy();
    expect(users.size).toBe(1);
  });

  it("doesn't take an email address from another user", async () => {
    failures.AdminCreateUser = [refusal("AliasExistsException")];
    await expect(deploy()).rejects.toThrow("doesn't take it from them");
    expect(lastInput("AdminCreateUser").ForceAliasCreation).toBeUndefined();
  });

  it("doesn't take over the user of an interrupted create", async () => {
    lost.AdminCreateUser = [refusal("InternalErrorException", 500)];
    await expect(deploy()).rejects.toThrow();
    await expect(deploy()).rejects.toThrow();
    await aws.destroy();
    expect(users.size).toBe(1);
  });

  it("creates a disabled user, also after a rate limit", async () => {
    failures.AdminDisableUser = [refusal("TooManyRequestsException")];
    await deploy({ Enabled: false });
    expect(ada().enabled).toBe(false);
    expect(takeWrites()).toEqual([
      "AdminCreateUser",
      "AdminDisableUser",
      "AdminDisableUser",
    ]);
    await deploy({ Enabled: true });
    expect(ada().enabled).toBe(true);
  });

  it("deletes the new user if Cognito refuses to disable it", async () => {
    failures.AdminDisableUser = [refusal("NotAuthorizedException")];
    await expect(deploy({ Enabled: false })).rejects.toThrow();
    expect(users.size).toBe(0);
  });

  it("takes the temporary password only as a credential", async () => {
    await expect(deploy({ TemporaryPassword: PASSWORD })).rejects.toThrow(
      "TemporaryPassword must be a credential",
    );
    expect(writes()).toEqual([]);

    vi.stubEnv("TEMPORARY_PASSWORD", PASSWORD);
    const withPassword = (version: string) =>
      aws.deploy(() => {
        const source = new sources.Env("password", {
          config: { key: "TEMPORARY_PASSWORD", version },
        });
        new CognitoUser("user", {
          config: {
            UserPoolId,
            Username: "ada",
            MessageAction: "SUPPRESS",
            TemporaryPassword: source.credentials.value,
          },
        });
      });
    await withPassword("1");
    expect(lastInput("AdminCreateUser")).toMatchObject({
      TemporaryPassword: PASSWORD,
      MessageAction: "SUPPRESS",
    });
    takeWrites();
    // A new version changes nothing for a user that exists.
    await withPassword("2");
    expect(takeWrites()).toEqual([]);
    const stored = readdirSync(aws.dir).map((file) =>
      readFileSync(join(aws.dir, file), "latin1"),
    );
    expect(stored.join()).not.toContain(PASSWORD);
    expect(JSON.stringify(aws.events)).not.toContain(PASSWORD);
  });

  it("refuses to replace a user", async () => {
    await deploy();
    takeWrites();
    await expect(deploy({ Username: "eve" })).rejects.toThrow(
      "permanently deletes the user's account",
    );
    expect(takeWrites()).toEqual([]);
  });

  it("counts as gone when the user is gone", async () => {
    await deploy();
    users.clear();
    await aws.destroy();
    expect(users.size).toBe(0);
  });
});

describe("CognitoGroupMembership", () => {
  const deploy = (GroupName = "admins") =>
    aws.deploy(() => {
      new CognitoGroupMembership("member", {
        config: { UserPoolId, GroupName, Username: "ada" },
      });
    });
  const groups = () => [...users.get("ada")!.groups];

  beforeEach(() => {
    users.set("ada", { attributes: {}, enabled: true, groups: new Set() });
  });

  it("adds a user, adds them again after drift, and removes them", async () => {
    await deploy();
    await deploy();
    expect(takeWrites()).toEqual(["AdminAddUserToGroup"]);
    users.get("ada")!.groups.clear();
    await deploy();
    expect(groups()).toEqual(["admins"]);
    await aws.destroy();
    expect(groups()).toEqual([]);
  });

  it("refuses a membership that exists, and keeps it", async () => {
    users.get("ada")!.groups.add("admins");
    await expect(deploy()).rejects.toThrow("is already in the group");
    await aws.destroy();
    expect(groups()).toEqual(["admins"]);
  });

  it("doesn't take over the membership of an interrupted create", async () => {
    lost.AdminAddUserToGroup = [refusal("InternalErrorException", 500)];
    await expect(deploy()).rejects.toThrow();
    await expect(deploy()).rejects.toThrow();
    expect(writes()).toEqual(["AdminAddUserToGroup"]);
  });

  it("says that the user is missing", async () => {
    users.clear();
    await expect(deploy()).rejects.toThrow("The user ada was not found");
    expect(writes()).toEqual([]);
  });

  it("refuses to move a user to another group", async () => {
    await deploy();
    takeWrites();
    await expect(deploy("staff")).rejects.toThrow(
      "takes the user out of the group",
    );
    expect(takeWrites()).toEqual([]);
    expect(groups()).toEqual(["admins"]);
  });

  it("counts as gone when the user is gone", async () => {
    await deploy();
    users.clear();
    await aws.destroy();
  });

  it("is removed before the user", async () => {
    users.clear();
    await aws.deploy(() => {
      const user = new CognitoUser("user", {
        config: { UserPoolId, Username: "ada" },
      });
      new CognitoGroupMembership("member", {
        config: {
          UserPoolId,
          GroupName: "admins",
          Username: user.outputRef("Id"),
        },
      });
    });
    takeWrites();
    await aws.destroy();
    expect(takeWrites()).toEqual([
      "AdminRemoveUserFromGroup",
      "AdminDeleteUser",
    ]);
  });
});

describe("CognitoManagedLoginBranding", () => {
  const image = (text: string, ColorMode = "LIGHT") => ({
    Category: "FORM_LOGO" as const,
    ColorMode: ColorMode as "LIGHT",
    Extension: "SVG" as const,
    Bytes: Buffer.from(text).toString("base64"),
  });
  const Settings = { components: { form: { borderRadius: 8 } } };
  const deploy = (config: object = {}) =>
    aws.deploy(() => {
      new CognitoManagedLoginBranding("style", {
        config: { UserPoolId, ClientId: "client", ...config },
      });
    });
  const live = () => styles.get("style-1")!;
  const text = (index = 0) =>
    Buffer.from(live().Assets[index].Bytes).toString();

  it("creates a style, repairs drift and deletes it", async () => {
    const config = { Settings, Assets: [image("<svg>1</svg>")] };
    await deploy(config);
    expect(text()).toBe("<svg>1</svg>");
    await deploy(config);
    expect(takeWrites()).toEqual(["CreateManagedLoginBranding"]);

    live().Settings = { components: {} };
    live().Assets[0].Bytes = new Uint8Array([1]);
    await deploy(config);
    expect(live().Settings).toEqual(Settings);
    expect(text()).toBe("<svg>1</svg>");

    await aws.destroy();
    expect(styles.size).toBe(0);
  });

  it("keeps the settings of the editor while config has none", async () => {
    await deploy();
    expect(live()).toMatchObject({ UseCognitoProvidedValues: true });
    Object.assign(live(), { Settings, UseCognitoProvidedValues: undefined });
    await deploy({ ManagedLoginBrandingName: "shop" });
    expect(live()).toMatchObject({
      Settings,
      ManagedLoginBrandingName: "shop",
    });
  });

  it("keeps the style of Cognito when only the name changes", async () => {
    await deploy();
    await deploy({ ManagedLoginBrandingName: "shop" });
    expect(live()).toMatchObject({
      UseCognitoProvidedValues: true,
      ManagedLoginBrandingName: "shop",
    });
  });

  it("refuses images without settings", async () => {
    const message = "Assets needs Settings";
    const Assets = [image("one")];
    await expect(deploy({ Assets })).rejects.toThrow(message);
    expect(takeWrites()).toEqual([]);

    await deploy({ Settings, Assets });
    takeWrites();
    await expect(deploy({ Assets })).rejects.toThrow(message);
    await expect(deploy({ Assets: [image("two")] })).rejects.toThrow(message);
    expect(takeWrites()).toEqual([]);
    expect(live().Settings).toEqual(Settings);
  });

  it("goes back to the style of Cognito without the settings", async () => {
    await deploy({ Settings });
    await deploy();
    expect(live()).toMatchObject({ UseCognitoProvidedValues: true });
    expect(live().Settings).toBeUndefined();
  });

  it("replaces an image, but refuses to remove it", async () => {
    const dark = image("dark", "DARK");
    await deploy({ Settings, Assets: [image("one"), dark] });
    await deploy({ Settings, Assets: [image("two"), dark] });
    expect([text(0), text(1)]).toEqual(["two", "dark"]);
    takeWrites();
    await expect(deploy({ Settings, Assets: [image("two")] })).rejects.toThrow(
      "Cognito can't remove the image FORM_LOGO for the color mode DARK",
    );
    await expect(deploy()).rejects.toThrow("Cognito can't remove the image");
    expect(takeWrites()).toEqual([]);
  });

  it("refuses to remove the name", async () => {
    await deploy({ ManagedLoginBrandingName: "shop" });
    await expect(deploy()).rejects.toThrow(
      "keeps the ManagedLoginBrandingName",
    );
  });

  it("refuses a client that has a style, and keeps it", async () => {
    styles.set("theirs", { ClientId: "client", Assets: [] });
    await expect(deploy()).rejects.toThrow("already has a style");
    await aws.destroy();
    expect(styles.size).toBe(1);
  });

  it("refuses to replace a style", async () => {
    await deploy();
    takeWrites();
    await expect(deploy({ ClientId: "other" })).rejects.toThrow(
      "Replacing this CognitoManagedLoginBranding deletes the style",
    );
    expect(takeWrites()).toEqual([]);
  });

  it.each([
    [{ Settings: {} }, "Expected at least one setting"],
    [
      { Settings, Assets: [{ ...image("a"), Bytes: "<svg/>" }] },
      "0.Bytes: Invalid sensitive value",
    ],
    [{ Assets: [image("a"), image("b")] }, "Expected one for each Category"],
  ])("refuses %o", async (config, message) => {
    await expect(deploy(config)).rejects.toThrow(message);
  });
});
