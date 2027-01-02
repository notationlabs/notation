import { afterEach, beforeEach, expect, it } from "vitest";
import {
  OrganizationsAccount,
  OrganizationsDelegatedAdministrator,
  OrganizationsPolicyAttachment,
  OrganizationsResourcePolicy,
} from "src/resources/organizations";
import { awsError, fakeDeploys, sdkClient } from "./fake-aws-deploy";

const ROOT = "r-ab12";
const UNIT = "ou-ab12-11111111";
const Email = "ada.owner@example.com";
const Id = "111122223333";

type Account = {
  Id: string;
  Email: string;
  State: string;
  parent: string;
  input: any;
};
let accounts: Account[];
let attached: Set<string>;
let administrators: Set<string>;
let policy: { Id: string; Content: string } | undefined;
let policies: number;
let tags: Record<string, Record<string, string>>;
/** How often a request or a closing account is still unfinished. */
let unfinished: number;
let failureReason: string | undefined;
/** The errors that the next calls throw, by name. */
let failures: Record<string, Error[]>;
/** The errors that the next calls throw after they took effect, by name. */
let lost: Record<string, Error[]>;
let fake: ReturnType<typeof fakeDeploys>;

const shift = (errors: Record<string, Error[]>, call: string) => {
  const error = errors[call]?.shift();
  if (error) throw error;
};
const hangUp = () =>
  Object.assign(new Error("socket hang up"), { code: "ECONNRESET" });
const account = (id: string) => {
  const found = accounts.find((entry) => entry.Id === id);
  if (!found) throw awsError("AccountNotFoundException");
  return found;
};
const tagsOf = (list: { Key: string; Value: string }[] = []) =>
  Object.fromEntries(list.map(({ Key, Value }) => [Key, Value]));
const setting = () => ({
  ResourcePolicySummary: { Id: policy!.Id, Arn: `arn:aws:${policy!.Id}` },
  Content: policy!.Content,
});

beforeEach(() => {
  accounts = [];
  attached = new Set();
  administrators = new Set();
  policy = undefined;
  policies = 0;
  tags = {};
  unfinished = 2;
  failureReason = undefined;
  failures = {};
  lost = {};
  fake = fakeDeploys(
    sdkClient("organizations", "OrganizationsClient"),
    [
      OrganizationsAccount,
      OrganizationsDelegatedAdministrator,
      OrganizationsPolicyAttachment,
      OrganizationsResourcePolicy,
    ],
    {
      CreateAccount(input) {
        shift(failures, "CreateAccount");
        if (accounts.some((entry) => entry.Email === input.Email)) {
          failureReason = "EMAIL_ALREADY_EXISTS";
        } else if (!failureReason) {
          accounts.push({
            Id,
            Email: input.Email,
            State: "ACTIVE",
            parent: ROOT,
            input,
          });
          tags[Id] = tagsOf(input.Tags);
        }
        shift(lost, "CreateAccount");
        return { CreateAccountStatus: { Id: "car-1", State: "IN_PROGRESS" } };
      },
      DescribeCreateAccountStatus({ CreateAccountRequestId }) {
        expect(CreateAccountRequestId).toBe("car-1");
        shift(failures, "DescribeCreateAccountStatus");
        if (unfinished-- > 0) {
          return { CreateAccountStatus: { Id: "car-1", State: "IN_PROGRESS" } };
        }
        return {
          CreateAccountStatus: failureReason
            ? { Id: "car-1", State: "FAILED", FailureReason: failureReason }
            : { Id: "car-1", State: "SUCCEEDED", AccountId: Id },
        };
      },
      DescribeAccount({ AccountId }) {
        shift(failures, "DescribeAccount");
        const found = account(AccountId);
        if (found.State === "PENDING_CLOSURE" && unfinished-- <= 0) {
          found.State = "CLOSED";
        }
        return {
          Account: {
            Id: found.Id,
            Arn: `arn:aws:organizations::account/${found.Id}`,
            Email: found.Email,
            State: found.State,
          },
        };
      },
      // The parent is on the second page.
      ListParents: ({ ChildId, NextToken }) =>
        NextToken
          ? { Parents: [{ Id: account(ChildId).parent }] }
          : { Parents: [], NextToken: "2" },
      MoveAccount({ AccountId, SourceParentId, DestinationParentId }) {
        shift(failures, "MoveAccount");
        const found = account(AccountId);
        if (found.parent !== SourceParentId) {
          throw awsError("SourceParentNotFoundException");
        }
        found.parent = DestinationParentId;
      },
      CloseAccount({ AccountId }) {
        shift(failures, "CloseAccount");
        account(AccountId).State = "PENDING_CLOSURE";
        unfinished = 2;
      },
      RemoveAccountFromOrganization({ AccountId }) {
        shift(failures, "RemoveAccountFromOrganization");
        accounts = accounts.filter((entry) => entry !== account(AccountId));
      },
      ListTagsForResource: ({ ResourceId }) => ({
        Tags: Object.entries(tags[ResourceId] ?? {}).map(([Key, Value]) => ({
          Key,
          Value,
        })),
      }),
      TagResource({ ResourceId, Tags }) {
        tags[ResourceId] = { ...tags[ResourceId], ...tagsOf(Tags) };
      },
      UntagResource({ ResourceId, TagKeys }) {
        for (const key of TagKeys) delete tags[ResourceId]![key];
      },
      AttachPolicy({ PolicyId, TargetId }) {
        shift(failures, "AttachPolicy");
        const key = `${PolicyId} ${TargetId}`;
        if (attached.has(key)) {
          throw awsError("DuplicatePolicyAttachmentException");
        }
        attached.add(key);
        shift(lost, "AttachPolicy");
      },
      ListTargetsForPolicy: ({ PolicyId, NextToken }) =>
        NextToken
          ? {
              Targets: [...attached]
                .filter((key) => key.startsWith(PolicyId))
                .map((key) => ({ TargetId: key.split(" ")[1] })),
            }
          : { Targets: [], NextToken: "2" },
      DetachPolicy({ PolicyId, TargetId }) {
        shift(failures, "DetachPolicy");
        if (!attached.delete(`${PolicyId} ${TargetId}`)) {
          throw awsError("PolicyNotAttachedException");
        }
      },
      RegisterDelegatedAdministrator({ AccountId, ServicePrincipal }) {
        const key = `${AccountId} ${ServicePrincipal}`;
        if (administrators.has(key)) {
          throw awsError("AccountAlreadyRegisteredException");
        }
        administrators.add(key);
      },
      ListDelegatedServicesForAccount({ AccountId }) {
        const services = [...administrators]
          .filter((key) => key.startsWith(AccountId))
          .map((key) => ({ ServicePrincipal: key.split(" ")[1] }));
        if (!services.length) throw awsError("AccountNotRegisteredException");
        return { DelegatedServices: services };
      },
      DeregisterDelegatedAdministrator({ AccountId, ServicePrincipal }) {
        if (!administrators.delete(`${AccountId} ${ServicePrincipal}`)) {
          throw awsError("AccountNotRegisteredException");
        }
      },
      DescribeResourcePolicy() {
        if (!policy) throw awsError("ResourcePolicyNotFoundException");
        return { ResourcePolicy: setting() };
      },
      PutResourcePolicy({ Content, Tags }) {
        if (policy && Tags) throw awsError("InvalidInputException");
        policy = { Id: policy?.Id ?? `rp-${++policies}`, Content };
        if (Tags) tags[policy.Id] = tagsOf(Tags);
        shift(lost, "PutResourcePolicy");
        return { ResourcePolicy: setting() };
      },
      DeleteResourcePolicy() {
        policy = undefined;
      },
    },
  );
});

afterEach(() => fake.restore());

const calls = () => fake.takeWrites().map(([call]) => call);

const config = {
  Email,
  Name: "Ada Shop",
  ParentId: UNIT,
  Tags: { team: "shop" },
};
const deployAccount = (more: Record<string, unknown> = {}, options = {}) =>
  fake.deploy(
    () =>
      new OrganizationsAccount("org:shop", {
        config: { ...config, ...more } as typeof config,
      }),
    options,
  );

it("makes an account once, moves it, and then finds no change", async () => {
  failures.DescribeCreateAccountStatus = [
    awsError("TooManyRequestsException"),
    hangUp(),
  ];
  failures.MoveAccount = [awsError("ConcurrentModificationException")];
  await deployAccount({ RoleName: "Admin" });
  expect(calls()).toEqual(["CreateAccount", "MoveAccount", "MoveAccount"]);
  expect(accounts[0]).toMatchObject({
    parent: UNIT,
    input: {
      AccountName: "Ada Shop",
      RoleName: "Admin",
      Tags: [{ Key: "team", Value: "shop" }],
    },
  });
  await deployAccount({ RoleName: "Admin" });
  expect(calls()).toEqual([]);

  // Someone else moves and tags the account.
  accounts[0]!.parent = ROOT;
  tags[Id] = { other: "1" };
  await deployAccount({ RoleName: "Admin" });
  expect(calls()).toEqual(["MoveAccount", "UntagResource", "TagResource"]);
  expect(tags[Id]).toEqual({ team: "shop" });
});

it("keeps the account if the move fails, and moves it later", async () => {
  failures.MoveAccount = [awsError("DestinationParentNotFoundException")];
  await expect(deployAccount()).rejects.toThrow("couldn't configure it");
  await deployAccount();
  expect(calls()).toEqual(["CreateAccount", "MoveAccount", "MoveAccount"]);
  expect(accounts).toHaveLength(1);
  expect(accounts[0]!.parent).toBe(UNIT);
});

it("never makes a second account after an interrupted create", async () => {
  lost.CreateAccount = [hangUp()];
  await expect(deployAccount()).rejects.toThrow();
  await expect(deployAccount()).rejects.toThrow(
    "another AWS account uses the email address",
  );
  expect(accounts).toHaveLength(1);
  // Nothing says that the account is ours, so a destroy leaves it alone.
  await fake.destroy().catch(() => {});
  expect(accounts[0]!.State).toBe("ACTIVE");
});

it("keeps the record of a request that it can't read", async () => {
  failures.DescribeCreateAccountStatus = [
    awsError("AccessDeniedException", "Not allowed", 403),
  ];
  await expect(deployAccount()).rejects.toThrow("Not allowed");
  expect(calls()).toEqual(["CreateAccount"]);
  await expect(deployAccount()).rejects.toThrow("uses the email address");
});

it("says why AWS made no account", async () => {
  failureReason = "ACCOUNT_LIMIT_EXCEEDED";
  await expect(deployAccount()).rejects.toThrow("ACCOUNT_LIMIT_EXCEEDED");
  failureReason = undefined;
  unfinished = 0;
  await deployAccount();
  expect(accounts).toHaveLength(1);
});

it("never shows the email address", async () => {
  failures.CreateAccount = [
    awsError("InvalidInputException", `The address ${Email} is invalid`),
  ];
  const error = await deployAccount().catch((thrown) => thrown);
  expect(error).toBeInstanceOf(Error);
  await deployAccount();
  const moved = await deployAccount({ Email: "new.owner@example.com" }).catch(
    (thrown) => thrown,
  );
  expect(moved.message).toContain("can only set Email when it creates");
  const wrong = await deployAccount({ Email: "ada owner@x" }).catch(
    (thrown) => thrown,
  );
  const shown = JSON.stringify(fake.events) + moved.message + wrong.message;
  expect(shown).not.toMatch(/owner@|ada owner|Ada Shop/);
  expect(calls()).toEqual(["CreateAccount", "CreateAccount", "MoveAccount"]);
});

it.each(["RoleName", "IamUserAccessToBilling", "Name"])(
  "refuses a new %s",
  async (name) => {
    await deployAccount();
    await expect(deployAccount({ [name]: "ALLOW" })).rejects.toThrow(
      `can only set ${name} when it creates the account`,
    );
  },
);

it("deletes an account only after an explicit choice", async () => {
  await deployAccount();
  await expect(fake.deploy(() => {})).rejects.toThrow("Set OnDelete");
  await expect(fake.destroy()).rejects.toThrow("Set OnDelete");
  expect(calls()).toEqual(["CreateAccount", "MoveAccount"]);

  await deployAccount({ OnDelete: "CLOSE" });
  await fake.destroy();
  expect(calls()).toEqual(["CloseAccount"]);
  expect(accounts[0]!.State).toBe("CLOSED");
});

it("removes an account from the organization without closing it", async () => {
  await deployAccount({ OnDelete: "REMOVE" });
  calls();
  failures.RemoveAccountFromOrganization = [
    awsError("ConstraintViolationException", "Too young"),
  ];
  await expect(fake.destroy()).rejects.toThrow(/Too young.*four days old/);
  await fake.destroy();
  expect(calls()).toEqual([
    "RemoveAccountFromOrganization",
    "RemoveAccountFromOrganization",
  ]);
  expect(accounts).toEqual([]);
});

it("reports a close that AWS refuses, and continues one that runs", async () => {
  await deployAccount({ OnDelete: "CLOSE" });
  calls();
  failures.CloseAccount = [awsError("ConstraintViolationException", "Quota")];
  await expect(fake.destroy()).rejects.toThrow(/Quota.*still open/);
  accounts[0]!.State = "PENDING_CLOSURE";
  await fake.destroy();
  expect(calls()).toEqual(["CloseAccount"]);
});

it("reports an account that someone else closed", async () => {
  await deployAccount();
  accounts[0]!.State = "CLOSED";
  await expect(deployAccount()).rejects.toThrow("Someone closed the account");
  await deployAccount({ OnDelete: "CLOSE" }, { driftDetection: false });
  await fake.destroy();
  expect(calls()).toEqual(["CreateAccount", "MoveAccount"]);
});

it("doesn't take an error about the organization for a missing account", async () => {
  await deployAccount({ OnDelete: "CLOSE" });
  calls();
  const noOrganization = () =>
    awsError("AWSOrganizationsNotInUseException", "No organization", 404);
  failures.DescribeAccount = [noOrganization()];
  await expect(deployAccount({ OnDelete: "CLOSE" })).rejects.toThrow(
    "No organization",
  );
  failures.DescribeAccount = [noOrganization()];
  await expect(fake.destroy()).rejects.toThrow("No organization");
  expect(calls()).toEqual([]);
});

const PolicyId = "p-12345678";
const deployAttachment = (TargetId = UNIT) =>
  fake.deploy(
    () =>
      new OrganizationsPolicyAttachment("org:stay", {
        config: { PolicyId, TargetId },
      }),
  );

it("attaches a policy, again after someone detached it, and detaches it", async () => {
  failures.AttachPolicy = [awsError("PolicyChangesInProgressException")];
  await deployAttachment();
  await deployAttachment();
  expect(calls()).toEqual(["AttachPolicy", "AttachPolicy"]);
  attached.clear();
  await deployAttachment();
  expect(calls()).toEqual(["AttachPolicy"]);

  await expect(deployAttachment(Id)).rejects.toThrow("Cannot replace");
  failures.DetachPolicy = [
    awsError("ConstraintViolationException", "Last policy"),
  ];
  await expect(fake.destroy()).rejects.toThrow(/Last policy.*at least one/);
  expect(attached.size).toBe(1);
  attached.clear();
  await fake.destroy();
});

it("never takes over an attachment", async () => {
  attached.add(`${PolicyId} ${UNIT}`);
  await expect(deployAttachment()).rejects.toThrow("is already attached");
  await fake.destroy();
  attached.clear();
  lost.AttachPolicy = [hangUp()];
  await expect(deployAttachment()).rejects.toThrow();
  await expect(deployAttachment()).rejects.toThrow("is already attached");
  await fake.destroy().catch(() => {});
  expect(attached.size).toBe(1);
});

const ServicePrincipal = "guardduty.amazonaws.com";
const deployAdministrator = () =>
  fake.deploy(
    () =>
      new OrganizationsDelegatedAdministrator("org:security", {
        config: { AccountId: Id, ServicePrincipal },
      }),
  );

it("registers and deregisters a delegated administrator", async () => {
  await deployAdministrator();
  await deployAdministrator();
  expect(calls()).toEqual(["RegisterDelegatedAdministrator"]);
  administrators.clear();
  await deployAdministrator();
  expect(administrators.size).toBe(1);
  await fake.destroy();
  expect(administrators.size).toBe(0);

  administrators.add(`${Id} ${ServicePrincipal}`);
  await expect(deployAdministrator()).rejects.toThrow("already a delegated");
  await fake.destroy();
  expect(administrators.size).toBe(1);
});

const statement = (AWS: string) => ({
  Effect: "Allow" as const,
  Principal: { AWS },
  Action: "organizations:ListPolicies",
  Resource: "*",
});
const document = (account: string) => ({
  Version: "2012-10-17" as const,
  Statement: [statement(account)],
});
const deployPolicy = (
  Content: object = document(Id),
  Tags?: Record<string, string>,
) =>
  fake.deploy(
    () =>
      new OrganizationsResourcePolicy("org:delegation", {
        config: { Content: Content as ReturnType<typeof document>, Tags },
      }),
  );

it("writes the policy of the organization, and changes its tags apart", async () => {
  await deployPolicy(undefined, { team: "shop" });
  // AWS can return the same policy in another form.
  policy!.Content = JSON.stringify(document(`arn:aws:iam::${Id}:root`));
  await deployPolicy(undefined, { team: "shop" });
  expect(calls()).toEqual(["PutResourcePolicy"]);

  await deployPolicy(document("444455556666"), { team: "web" });
  expect(fake.takeWrites()).toEqual([
    ["PutResourcePolicy", { Content: expect.stringContaining("444455556666") }],
    [
      "TagResource",
      { ResourceId: "rp-1", Tags: [{ Key: "team", Value: "web" }] },
    ],
  ]);
  policy!.Content = JSON.stringify(document("999999999999"));
  await deployPolicy(document("444455556666"), { team: "web" });
  expect(policy!.Content).toContain("444455556666");
  await fake.destroy();
  expect(policy).toBeUndefined();
});

it("leaves the policy of someone else alone", async () => {
  await deployPolicy();
  policy = { Id: "rp-other", Content: JSON.stringify(document(Id)) };
  calls();
  await expect(deployPolicy()).rejects.toThrow("already has the resource");
  await fake.destroy();
  expect(calls()).toEqual([]);
  expect(policy.Id).toBe("rp-other");
});

it("never takes over the policy of an interrupted create", async () => {
  lost.PutResourcePolicy = [hangUp()];
  await expect(deployPolicy()).rejects.toThrow();
  await expect(deployPolicy()).rejects.toThrow("already has the resource");
  await fake.destroy().catch(() => {});
  expect(policy).toBeDefined();
});

it("refuses a statement with NotAction", async () => {
  const { Action, ...rest } = statement(Id);
  await expect(
    deployPolicy({
      Version: "2012-10-17",
      Statement: [{ ...rest, NotAction: Action }],
    }),
  ).rejects.toThrow("no NotAction");
  expect(calls()).toEqual([]);
});
