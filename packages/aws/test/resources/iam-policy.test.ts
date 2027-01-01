import { afterEach, expect, it, vi } from "vitest";
import { AwsError } from "@notation/blueprints-aws-iam";
import {
  ResourceAlreadyExistsError,
  ResourceNotFoundError,
  ResourceOperationPendingError,
} from "@notation/resource";
import { IAMPolicy } from "src/resources/iam";
import { iamClient } from "src/resources/utils/aws-clients";

const Arn = "arn:aws:iam::123456789012:policy/shop";
const allow = (Action: string) => ({
  Version: "2012-10-17" as const,
  Statement: [{ Effect: "Allow" as const, Action, Resource: "*" }],
});
const config = { PolicyName: "shop", PolicyDocument: allow("s3:GetObject") };
const policy = new IAMPolicy("policy", { config });

function answer(method: string, run: (input: any) => unknown = () => {}) {
  return vi
    .spyOn(iamClient() as any, method)
    .mockImplementation(async (input) => run(input) ?? {});
}

function refuse(code: string, kind: string, status = 409) {
  return () => {
    throw new AwsError({
      service: "iam",
      call: "Call",
      message: code,
      code,
      status,
      matched: { kind, code, status },
    } as any);
  };
}

/** Answers reads with a policy whose default is v1. */
function live(document: object) {
  answer("getPolicy", () => ({
    Policy: { Arn, PolicyId: "ID", DefaultVersionId: "v1" },
  }));
  answer("getPolicyVersion", () => ({
    PolicyVersion: { Document: encodeURIComponent(JSON.stringify(document)) },
  }));
}

const update = (context?: object) =>
  policy.update!(
    { Arn },
    { PolicyDocument: config.PolicyDocument } as never,
    config,
    {} as never,
    context as never,
  );

afterEach(() => {
  vi.restoreAllMocks();
});

it("deletes only the version that it replaces", async () => {
  live(allow("s3:PutObject"));
  const create = answer("createPolicyVersion");
  const remove = answer("deletePolicyVersion");
  await update();
  expect(create).toHaveBeenCalledWith({
    PolicyArn: Arn,
    PolicyDocument: JSON.stringify(config.PolicyDocument),
    SetAsDefault: true,
  });
  expect(remove.mock.calls).toEqual([[{ PolicyArn: Arn, VersionId: "v1" }]]);
});

it.each([
  ["IAM refuses the delete", refuse("DeleteConflictException", "refused")],
  ["IAM fails", refuse("ServiceFailureException", "unknown", 500)],
])("repeats only the delete when %s", async (_case, fail) => {
  live(allow("s3:PutObject"));
  const create = answer("createPolicyVersion");
  answer("deletePolicyVersion", fail);
  const error = await update().catch((error) => error);
  expect(ResourceOperationPendingError.is(error)).toBe(true);

  const remove = answer("deletePolicyVersion");
  await update(error.callbackContext);
  expect(create).toHaveBeenCalledTimes(1);
  expect(remove).toHaveBeenLastCalledWith({ PolicyArn: Arn, VersionId: "v1" });
});

it("changes nothing when the document is already in effect", async () => {
  live(config.PolicyDocument);
  const create = answer("createPolicyVersion");
  const remove = answer("deletePolicyVersion");
  await update();
  expect(create).not.toHaveBeenCalled();
  expect(remove).not.toHaveBeenCalled();
});

it("keeps the old version when IAM refuses the new one", async () => {
  live(allow("s3:PutObject"));
  answer(
    "createPolicyVersion",
    refuse("MalformedPolicyDocumentException", "unknown", 400),
  );
  const remove = answer("deletePolicyVersion");
  await expect(update()).rejects.toThrow("MalformedPolicyDocument");
  expect(remove).not.toHaveBeenCalled();
});

it("doesn't take a missing version for a missing policy", async () => {
  live(config.PolicyDocument);
  answer("getPolicyVersion", refuse("NoSuchEntityException", "not found", 404));
  const error = await policy.read!({ Arn }).catch((error) => error);
  expect(ResourceNotFoundError.is(error)).toBe(false);
  expect(ResourceOperationPendingError.is(error)).toBe(true);
});

it("doesn't report a taken name as a policy that deploy can take over", async () => {
  answer(
    "createPolicy",
    refuse("EntityAlreadyExistsException", "already exists"),
  );
  const error = await policy.create(config).catch((error) => error);
  expect(error.message).toContain("EntityAlreadyExists");
  expect(ResourceAlreadyExistsError.is(error)).toBe(false);
});
