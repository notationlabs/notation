import { afterEach, beforeEach, expect, it } from "vitest";
import { IdentityStoreUser } from "src/resources/identitystore";
import { awsError, fakeDeploys, sdkClient } from "./fake-aws-deploy";

const IdentityStoreId = "d-1234567890";
const PERSONAL = /ada|lovelace|example\.com|555-0100/i;

let users: Record<string, any>;
let made: number;
/** The errors that the next calls throw, by name. */
let failures: Record<string, Error[]>;
/** The errors that the next calls throw after they took effect, by name. */
let lost: Record<string, Error[]>;
let fake: ReturnType<typeof fakeDeploys>;

const shift = (errors: Record<string, Error[]>, call: string) => {
  const error = errors[call]?.shift();
  if (error) throw error;
};
const user = (id: string) => {
  if (!users[id]) throw awsError("ResourceNotFoundException", "No user", 404);
  return users[id];
};
const taken = (name: string) =>
  awsError("ConflictException", `The user name ${name} is taken`, 409);

beforeEach(() => {
  users = {};
  made = 0;
  failures = {};
  lost = {};
  fake = fakeDeploys(
    sdkClient("identitystore", "IdentitystoreClient"),
    [IdentityStoreUser],
    {
      CreateUser({ IdentityStoreId: _store, ...input }) {
        shift(failures, "CreateUser");
        if (Object.values(users).some((u) => u.UserName === input.UserName)) {
          throw taken(input.UserName);
        }
        const UserId = `user-${++made}`;
        users[UserId] = { UserStatus: "ENABLED", ...input };
        shift(lost, "CreateUser");
        return { UserId, IdentityStoreId };
      },
      DescribeUser: ({ UserId }) => ({ UserId, ...user(UserId) }),
      UpdateUser({ UserId, Operations }) {
        shift(failures, "UpdateUser");
        for (const { AttributePath, AttributeValue } of Operations) {
          const names = AttributePath.split(".").map(
            (name: string) => name[0]!.toUpperCase() + name.slice(1),
          );
          const [first, second] = names;
          if (second) {
            user(UserId)[first] = {
              ...user(UserId)[first],
              [second]: AttributeValue,
            };
          } else user(UserId)[first] = AttributeValue;
        }
      },
      DeleteUser({ UserId }) {
        user(UserId);
        delete users[UserId];
      },
    },
  );
});

afterEach(() => fake.restore());

const calls = () => fake.takeWrites().map(([call]) => call);

const ada = {
  UserName: "ada@example.com",
  DisplayName: "Ada Lovelace",
  Name: { GivenName: "Ada", FamilyName: "Lovelace" },
  Emails: [{ Value: "ada@example.com", Type: "work", Primary: true }],
};
const deploy = (more: Record<string, unknown> = {}) =>
  fake.deploy(
    () =>
      new IdentityStoreUser("people:first", {
        config: { IdentityStoreId, ...ada, ...more },
      }),
  );
const messageOf = async (run: Promise<unknown>) => {
  const error = await run.then(
    () => undefined,
    (thrown) => thrown,
  );
  expect(error).toBeInstanceOf(Error);
  return (error as Error).message;
};

it("creates a user, and then sends only what changed", async () => {
  await deploy();
  // AWS can add members to an entry.
  users["user-1"].Emails[0].Extra = "1";
  await deploy();
  expect(fake.takeWrites()).toEqual([
    ["CreateUser", { IdentityStoreId, ...ada }],
  ]);

  await deploy({
    DisplayName: "Ada King",
    Name: { GivenName: "Ada", FamilyName: "King" },
  });
  expect(fake.takeWrites()).toEqual([
    [
      "UpdateUser",
      {
        IdentityStoreId,
        UserId: "user-1",
        Operations: [
          { AttributePath: "displayName", AttributeValue: "Ada King" },
          { AttributePath: "name.familyName", AttributeValue: "King" },
          { AttributePath: "name.givenName", AttributeValue: "Ada" },
        ],
      },
    ],
  ]);
  await fake.destroy();
  expect(users).toEqual({});
});

it("sets back what someone else changed or removed", async () => {
  await deploy({ UserStatus: "DISABLED" });
  calls();
  delete users["user-1"].DisplayName;
  users["user-1"].Name.GivenName = "Eve";
  users["user-1"].UserStatus = "ENABLED";
  // Not in the config, so deploy leaves it alone.
  users["user-1"].Title = "Countess";
  await deploy({ UserStatus: "DISABLED" });
  expect(users["user-1"]).toMatchObject({
    ...ada,
    UserStatus: "DISABLED",
    Title: "Countess",
  });
  expect(calls()).toEqual(["UpdateUser"]);
});

it("disables a new user, also if the first try fails", async () => {
  failures.UpdateUser = [
    awsError("ThrottlingException", "Slow down", 400),
    awsError("AccessDeniedException", "Not allowed", 403),
  ];
  const message = await messageOf(deploy({ UserStatus: "DISABLED" }));
  expect(message).toContain("couldn't configure it");
  await deploy({ UserStatus: "DISABLED" });
  expect(calls()).toEqual([
    "CreateUser",
    "UpdateUser",
    "UpdateUser",
    "UpdateUser",
  ]);
  expect(Object.keys(users)).toEqual(["user-1"]);
  expect(users["user-1"].UserStatus).toBe("DISABLED");
});

it("accepts a new email address once the user has it", async () => {
  await deploy();
  calls();
  const Emails = [{ Value: "king@example.com", Primary: false }];
  // The rest of the change is made, such as a user that has to be disabled.
  const message = await messageOf(deploy({ Emails, UserStatus: "DISABLED" }));
  expect(message).toContain("can only set Emails when it creates the user");
  expect(message).not.toMatch(PERSONAL);
  expect(users["user-1"].UserStatus).toBe("DISABLED");
  expect(users["user-1"].Emails).toEqual(ada.Emails);

  users["user-1"].Emails = [{ Value: "king@example.com", Type: "work" }];
  await deploy({ Emails, UserStatus: "DISABLED" });
  calls();
  await deploy({ Emails, UserStatus: "DISABLED" });
  expect(calls()).toEqual([]);
  await deploy({ Emails: undefined, UserStatus: "DISABLED" });
  expect(users["user-1"].Emails).toHaveLength(1);
});

it.each([
  ["DisplayName", { DisplayName: undefined }],
  ["Name.FamilyName", { Name: { GivenName: "Ada" } }],
  ["Name", { Name: undefined }],
])("refuses to remove %s", async (name, more) => {
  await deploy();
  const message = await messageOf(deploy(more));
  expect(message).toContain(`how to remove ${name} from a user`);
  expect(message).not.toMatch(PERSONAL);
});

it("never takes over a user, or makes one twice", async () => {
  users.other = { UserName: ada.UserName };
  const message = await messageOf(deploy());
  expect(message).toContain("already has a user with this UserName");
  await fake.destroy();
  expect(Object.keys(users)).toEqual(["other"]);

  users = {};
  lost.CreateUser = [
    Object.assign(new Error("socket hang up"), { code: "ECONNRESET" }),
  ];
  await messageOf(deploy());
  expect(await messageOf(deploy())).toContain("already has a user");
  await fake.destroy().catch(() => {});
  expect(Object.keys(users)).toEqual(["user-1"]);
});

it("never shows personal data in a plan, an event or an error", async () => {
  const PhoneNumbers = [{ Value: "+1 555-0100" }];
  const invalid = `The values ${ada.UserName}, Ada Lovelace and +1 555-0100 are invalid`;
  failures.CreateUser = [awsError("ValidationException", invalid)];
  await messageOf(deploy({ PhoneNumbers }));
  await deploy({ PhoneNumbers });
  await deploy({ PhoneNumbers, DisplayName: "Ada King" });
  failures.UpdateUser = [taken("ada@example.com")];
  await messageOf(deploy({ PhoneNumbers, DisplayName: "Ada L" }));
  await deploy({ PhoneNumbers, DisplayName: "Ada King" });
  users["user-1"].Emails = [{ Value: "other@example.com" }];
  await messageOf(deploy({ PhoneNumbers, DisplayName: "Ada King" }));
  await messageOf(deploy({ Emails: [{ Value: "" }, { Value: "ada" }] }));
  await messageOf(deploy({ PhoneNumbers, Name: { GivenName: "Ada" } }));
  expect(fake.events.length).toBeGreaterThan(10);
  expect(JSON.stringify(fake.events)).not.toMatch(PERSONAL);
});

it("creates a user again that someone deleted", async () => {
  await deploy();
  users = {};
  await deploy();
  expect(Object.keys(users)).toEqual(["user-2"]);
  users = {};
  await fake.destroy();
});
