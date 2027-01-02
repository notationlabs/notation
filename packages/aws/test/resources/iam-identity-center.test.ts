import { afterEach, beforeEach, expect, it } from "vitest";
import {
  IAMIdentityCenterAccountAssignment,
  IAMIdentityCenterPermissionSetInlinePolicy,
  IAMIdentityCenterPermissionSetPermissionsBoundary,
  IAMIdentityCenterTrustedTokenIssuer,
} from "src/resources/sso-admin";
import { awsError, fakeDeploys, sdkClient } from "./fake-aws-deploy";

const InstanceArn = "arn:aws:sso:::instance/ssoins-0123456789abcdef";
const PermissionSetArn =
  "arn:aws:sso:::permissionSet/ssoins-0123456789abcdef/ps-0123456789abcdef";
const PrincipalId = "11111111-2222-3333-4444-555555555555";
const TargetId = "111122223333";

let assignments: any[];
let inlinePolicy: string;
let boundary: any;
let issuers: Record<string, any>;
let made: number;
/** How often a request is still unfinished. */
let unfinished: number;
let requestFails: boolean;
/** Whether the answer to a create says nothing about the request. */
let emptyAnswer: boolean;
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
const progress = () => {
  if (unfinished-- > 0) return { Status: "IN_PROGRESS", RequestId: "r-1" };
  return requestFails
    ? { Status: "FAILED", RequestId: "r-1", FailureReason: "No such role" }
    : { Status: "SUCCEEDED", RequestId: "r-1" };
};
const issuer = (arn: string) => {
  if (!issuers[arn]) throw awsError("ResourceNotFoundException");
  return issuers[arn];
};

beforeEach(() => {
  assignments = [];
  inlinePolicy = "";
  boundary = undefined;
  issuers = {};
  made = 0;
  unfinished = 2;
  requestFails = false;
  emptyAnswer = false;
  failures = {};
  lost = {};
  fake = fakeDeploys(
    sdkClient("sso-admin", "SSOAdminClient"),
    [
      IAMIdentityCenterAccountAssignment,
      IAMIdentityCenterPermissionSetInlinePolicy,
      IAMIdentityCenterPermissionSetPermissionsBoundary,
      IAMIdentityCenterTrustedTokenIssuer,
    ],
    {
      CreateAccountAssignment(input) {
        shift(failures, "CreateAccountAssignment");
        unfinished = 2;
        if (!requestFails) {
          assignments.push({
            AccountId: input.TargetId,
            PrincipalType: input.PrincipalType,
            PrincipalId: input.PrincipalId,
          });
        }
        shift(lost, "CreateAccountAssignment");
        if (emptyAnswer) return {};
        return { AccountAssignmentCreationStatus: progress() };
      },
      DescribeAccountAssignmentCreationStatus(input) {
        expect(input.AccountAssignmentCreationRequestId).toBe("r-1");
        shift(failures, "DescribeAccountAssignmentCreationStatus");
        return { AccountAssignmentCreationStatus: progress() };
      },
      // The assignments are on the second page.
      ListAccountAssignments: ({ NextToken }) =>
        NextToken
          ? { AccountAssignments: assignments }
          : { AccountAssignments: [], NextToken: "2" },
      DeleteAccountAssignment() {
        unfinished = 2;
        if (!assignments.length) throw awsError("ResourceNotFoundException");
        if (!requestFails) assignments = [];
        return { AccountAssignmentDeletionStatus: progress() };
      },
      DescribeAccountAssignmentDeletionStatus(input) {
        expect(input.AccountAssignmentDeletionRequestId).toBe("r-1");
        shift(failures, "DescribeAccountAssignmentDeletionStatus");
        return { AccountAssignmentDeletionStatus: progress() };
      },
      GetInlinePolicyForPermissionSet: () => ({ InlinePolicy: inlinePolicy }),
      PutInlinePolicyToPermissionSet({ InlinePolicy }) {
        shift(failures, "PutInlinePolicyToPermissionSet");
        inlinePolicy = InlinePolicy;
        shift(lost, "PutInlinePolicyToPermissionSet");
      },
      DeleteInlinePolicyFromPermissionSet() {
        inlinePolicy = "";
      },
      GetPermissionsBoundaryForPermissionSet() {
        if (!boundary) throw awsError("ResourceNotFoundException");
        return { PermissionsBoundary: boundary };
      },
      PutPermissionsBoundaryToPermissionSet({ PermissionsBoundary }) {
        const own = PermissionsBoundary.CustomerManagedPolicyReference;
        boundary = own
          ? { CustomerManagedPolicyReference: { Path: "/", ...own } }
          : PermissionsBoundary;
      },
      DeletePermissionsBoundaryFromPermissionSet() {
        if (!boundary) throw awsError("ResourceNotFoundException");
        boundary = undefined;
      },
      ListTrustedTokenIssuers: () => ({
        TrustedTokenIssuers: Object.entries(issuers).map(([arn, { Name }]) => ({
          TrustedTokenIssuerArn: arn,
          Name,
        })),
      }),
      CreateTrustedTokenIssuer({ Tags = [], ...input }) {
        const arn = `arn:aws:sso::issuer-${++made}`;
        issuers[arn] = { ...input, Tags };
        shift(lost, "CreateTrustedTokenIssuer");
        return { TrustedTokenIssuerArn: arn };
      },
      DescribeTrustedTokenIssuer: ({ TrustedTokenIssuerArn }) =>
        issuer(TrustedTokenIssuerArn),
      UpdateTrustedTokenIssuer({ TrustedTokenIssuerArn, ...input }) {
        const live = issuer(TrustedTokenIssuerArn);
        live.Name = input.Name;
        Object.assign(
          live.TrustedTokenIssuerConfiguration.OidcJwtConfiguration,
          input.TrustedTokenIssuerConfiguration.OidcJwtConfiguration,
        );
      },
      DeleteTrustedTokenIssuer({ TrustedTokenIssuerArn }) {
        issuer(TrustedTokenIssuerArn);
        delete issuers[TrustedTokenIssuerArn];
      },
      ListTagsForResource: ({ ResourceArn }) => ({
        Tags: issuer(ResourceArn).Tags,
      }),
      TagResource({ ResourceArn, Tags }) {
        issuer(ResourceArn).Tags.push(...Tags);
      },
      UntagResource({ ResourceArn, TagKeys }) {
        const live = issuer(ResourceArn);
        live.Tags = live.Tags.filter(({ Key }: any) => !TagKeys.includes(Key));
      },
    },
  );
});

afterEach(() => fake.restore());

const calls = () => fake.takeWrites().map(([call]) => call);

const deployAssignment = (account = TargetId) =>
  fake.deploy(
    () =>
      new IAMIdentityCenterAccountAssignment("access:ada", {
        config: {
          InstanceArn,
          TargetId: account,
          PermissionSetArn,
          PrincipalType: "USER",
          PrincipalId,
        },
      }),
  );

it("gives access, waits for it, and takes it away", async () => {
  // An earlier change of the permission set still spreads.
  failures.CreateAccountAssignment = [awsError("ConflictException")];
  failures.DescribeAccountAssignmentCreationStatus = [
    awsError("ThrottlingException"),
    hangUp(),
  ];
  await deployAssignment();
  expect(fake.takeWrites()).toEqual(
    Array(2).fill([
      "CreateAccountAssignment",
      {
        InstanceArn,
        TargetId,
        TargetType: "AWS_ACCOUNT",
        PermissionSetArn,
        PrincipalType: "USER",
        PrincipalId,
      },
    ]),
  );
  await deployAssignment();
  expect(calls()).toEqual([]);
  await expect(deployAssignment("444455556666")).rejects.toThrow(
    "Cannot replace",
  );

  failures.DescribeAccountAssignmentDeletionStatus = [
    awsError("ThrottlingException"),
  ];
  await fake.destroy();
  expect(calls()).toEqual(["DeleteAccountAssignment"]);
  expect(assignments).toEqual([]);
});

it("gives access again after someone took it away", async () => {
  await deployAssignment();
  assignments = [];
  await deployAssignment();
  expect(assignments).toHaveLength(1);
  assignments = [];
  await fake.destroy();
});

it("never takes over an assignment", async () => {
  assignments = [{ PrincipalType: "USER", PrincipalId }];
  await expect(deployAssignment()).rejects.toThrow("already has this access");
  await fake.destroy();
  expect(assignments).toHaveLength(1);
  expect(calls()).toEqual([]);

  assignments = [];
  lost.CreateAccountAssignment = [hangUp()];
  await expect(deployAssignment()).rejects.toThrow();
  await expect(deployAssignment()).rejects.toThrow("already has this access");
  await expect(fake.destroy()).rejects.toThrow("Cannot confirm");
  expect(calls()).toEqual(["CreateAccountAssignment"]);
});

it("doesn't ask twice if AWS returns no request", async () => {
  emptyAnswer = true;
  await expect(deployAssignment()).rejects.toThrow("returned no request");
  expect(calls()).toEqual(["CreateAccountAssignment"]);
});

it("doesn't take a group for a user with the same ID", async () => {
  assignments = [{ PrincipalType: "GROUP", PrincipalId }];
  await deployAssignment();
  expect(assignments).toHaveLength(2);
});

it("reports a request that fails", async () => {
  requestFails = true;
  await expect(deployAssignment()).rejects.toThrow("No such role");
  requestFails = false;
  await deployAssignment();
  requestFails = true;
  await expect(fake.destroy()).rejects.toThrow("can still use the account");
  requestFails = false;
  await fake.destroy();
  expect(assignments).toEqual([]);
});

const document = (Action: string) => ({
  Version: "2012-10-17" as const,
  Statement: [{ Effect: "Allow" as const, Action, Resource: "*" }],
});
const deployInline = (Action = "s3:ListBucket") =>
  fake.deploy(
    () =>
      new IAMIdentityCenterPermissionSetInlinePolicy("access:inline", {
        config: {
          InstanceArn,
          PermissionSetArn,
          InlinePolicy: document(Action),
        },
      }),
  );

it("writes an inline policy, and sets back a change", async () => {
  failures.PutInlinePolicyToPermissionSet = [awsError("ConflictException")];
  await deployInline();
  expect(calls()).toHaveLength(2);
  // The same policy in another form.
  inlinePolicy = JSON.stringify({
    Statement: { Resource: ["*"], Action: ["s3:ListBucket"], Effect: "Allow" },
    Version: "2012-10-17",
  });
  await deployInline();
  expect(calls()).toEqual([]);
  inlinePolicy = JSON.stringify(document("*"));
  await deployInline();
  expect(JSON.parse(inlinePolicy)).toEqual(document("s3:ListBucket"));
  await deployInline("s3:GetObject");
  expect(JSON.parse(inlinePolicy)).toEqual(document("s3:GetObject"));
  await fake.destroy();
  expect(inlinePolicy).toBe("");
});

it("never takes over an inline policy", async () => {
  inlinePolicy = JSON.stringify(document("*"));
  await expect(deployInline()).rejects.toThrow("already has an inline policy");
  expect(calls()).toEqual([]);
  inlinePolicy = "";
  lost.PutInlinePolicyToPermissionSet = [hangUp()];
  await expect(deployInline()).rejects.toThrow();
  await expect(deployInline()).rejects.toThrow("already has an inline policy");
  await expect(fake.destroy()).rejects.toThrow("Cannot confirm");
  expect(inlinePolicy).not.toBe("");
});

const own = { CustomerManagedPolicyReference: { Name: "limit" } };
const ofAws = { ManagedPolicyArn: "arn:aws:iam::aws:policy/PowerUserAccess" };
const deployBoundary = (PermissionsBoundary: any = own) =>
  fake.deploy(
    () =>
      new IAMIdentityCenterPermissionSetPermissionsBoundary("access:limit", {
        config: { InstanceArn, PermissionSetArn, PermissionsBoundary },
      }),
  );

it("sets a boundary, without a change for the path that AWS adds", async () => {
  await deployBoundary();
  await deployBoundary();
  expect(calls()).toEqual(["PutPermissionsBoundaryToPermissionSet"]);
  await deployBoundary(ofAws);
  expect(boundary).toEqual(ofAws);
  boundary = {
    ManagedPolicyArn: "arn:aws:iam::aws:policy/AdministratorAccess",
  };
  await deployBoundary(ofAws);
  expect(boundary).toEqual(ofAws);
  boundary = undefined;
  await deployBoundary(ofAws);
  expect(boundary).toEqual(ofAws);
  await fake.destroy();
  expect(boundary).toBeUndefined();

  boundary = ofAws;
  calls();
  await expect(deployBoundary()).rejects.toThrow("already has a permissions");
  expect(calls()).toEqual([]);
});

it.each([
  { ...own, ...ofAws },
  {},
  { ManagedPolicyArn: "arn:aws:iam::111122223333:policy/mine" },
])("refuses the boundary %j", async (value) => {
  await expect(deployBoundary(value)).rejects.toThrow();
  expect(calls()).toEqual([]);
});

const deployIssuer = ({
  Name = "okta",
  IssuerUrl = "https://login.example.com",
  ClaimAttributePath = "email",
  Tags = { team: "shop" } as Record<string, string>,
} = {}) =>
  fake.deploy(
    () =>
      new IAMIdentityCenterTrustedTokenIssuer("access:okta", {
        config: {
          InstanceArn,
          Name,
          Tags,
          TrustedTokenIssuerConfiguration: {
            OidcJwtConfiguration: {
              IssuerUrl,
              ClaimAttributePath,
              IdentityStoreAttributePath: "emails.value",
              JwksRetrievalOption: "OPEN_ID_DISCOVERY",
            },
          },
        },
      }),
  );

it("creates, changes and deletes a trusted token issuer", async () => {
  await deployIssuer();
  const [arn] = Object.keys(issuers);
  // No call can change the URL, so another form of it is no change.
  issuers[
    arn!
  ].TrustedTokenIssuerConfiguration.OidcJwtConfiguration.IssuerUrl += "/";
  await deployIssuer();
  expect(calls()).toEqual(["CreateTrustedTokenIssuer"]);

  await deployIssuer({ ClaimAttributePath: "sub", Tags: { team: "web" } });
  const [update, ...tagCalls] = fake.takeWrites();
  expect(update![1]).toEqual({
    TrustedTokenIssuerArn: arn,
    Name: "okta",
    TrustedTokenIssuerConfiguration: {
      OidcJwtConfiguration: {
        ClaimAttributePath: "sub",
        IdentityStoreAttributePath: "emails.value",
        JwksRetrievalOption: "OPEN_ID_DISCOVERY",
      },
    },
  });
  expect(tagCalls.map(([call]) => call)).toEqual(["TagResource"]);

  await expect(
    deployIssuer({ IssuerUrl: "https://other.example.com" }),
  ).rejects.toThrow("can't change the IssuerUrl");
  expect(calls()).toEqual([]);

  // Someone else deleted it.
  issuers = {};
  await deployIssuer({ ClaimAttributePath: "sub", Tags: { team: "web" } });
  expect(Object.keys(issuers)).toHaveLength(1);
  issuers = {};
  await fake.destroy();
});

it("never makes a second issuer after an interrupted create", async () => {
  lost.CreateTrustedTokenIssuer = [hangUp()];
  await expect(deployIssuer()).rejects.toThrow();
  await expect(deployIssuer()).rejects.toThrow("with the name okta");
  expect(Object.keys(issuers)).toHaveLength(1);
  await fake.destroy().catch(() => {});
  expect(Object.keys(issuers)).toHaveLength(1);
});
