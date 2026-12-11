import { afterEach, describe, expect, it, vi } from "vitest";
import {
  AwsError,
  AwsNotFoundError,
  AwsUnavailableError,
} from "@notation/blueprints-aws-iam";
import {
  ResourceCreationUnknownError,
  ResourceNotFoundError,
  ResourceOperationPendingError,
} from "@notation/resource";
import { iamClient } from "src/resources/utils/aws-clients";
import { LambdaIamRole } from "src/resources/lambda/lambda-role";
import { LambdaRolePolicyAttachment } from "src/resources/lambda/lambda-role-policy-attachment";

const key = {
  RoleName: "app-role",
  PolicyArn: "arn:aws:iam::aws:policy/service-role/AWSLambdaBasicExecutionRole",
};

const attachment = new LambdaRolePolicyAttachment("attachment", {
  dependencies: { role: new LambdaIamRole("role") },
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("LambdaRolePolicyAttachment", () => {
  it("attaches the policy to the role", async () => {
    const attach = vi
      .spyOn(iamClient(), "attachRolePolicy")
      .mockResolvedValue({});

    await attachment.create(key);

    expect(attach).toHaveBeenCalledWith(key);
  });

  it("reports an attach that failed before AWS answered as unknown", async () => {
    vi.spyOn(iamClient(), "attachRolePolicy").mockRejectedValue(
      new AwsError({
        service: "iam",
        call: "AttachRolePolicy",
        message: "AttachRolePolicy failed before AWS answered",
      }),
    );

    await expect(attachment.create(key)).rejects.toSatisfy(
      ResourceCreationUnknownError.is,
    );
  });

  it("reads an attachment that a later page lists", async () => {
    const list = vi
      .spyOn(iamClient(), "listAttachedRolePolicies")
      .mockResolvedValueOnce({
        AttachedPolicies: [
          { PolicyArn: "arn:aws:iam::aws:policy/Other", PolicyName: "Other" },
        ],
        IsTruncated: true,
        Marker: "page-2",
      })
      .mockResolvedValueOnce({
        AttachedPolicies: [
          {
            PolicyArn: key.PolicyArn,
            PolicyName: "AWSLambdaBasicExecutionRole",
          },
        ],
        IsTruncated: false,
      });

    await expect(attachment.read!(key)).resolves.toEqual(key);
    expect(list).toHaveBeenNthCalledWith(1, {
      RoleName: key.RoleName,
      Marker: undefined,
    });
    expect(list).toHaveBeenNthCalledWith(2, {
      RoleName: key.RoleName,
      Marker: "page-2",
    });
  });

  it("reads a policy that no page lists as not found", async () => {
    vi.spyOn(iamClient(), "listAttachedRolePolicies").mockResolvedValue({
      AttachedPolicies: [
        { PolicyArn: "arn:aws:iam::aws:policy/Other", PolicyName: "Other" },
      ],
      IsTruncated: false,
    });

    await expect(attachment.read!(key)).rejects.toSatisfy(
      ResourceNotFoundError.is,
    );
  });

  it("reads the attachment of a role that is gone as not found", async () => {
    vi.spyOn(iamClient(), "listAttachedRolePolicies").mockRejectedValue(
      new AwsNotFoundError({
        service: "iam",
        call: "ListAttachedRolePolicies",
        status: 404,
        code: "NoSuchEntityException",
        message: `The role with name ${key.RoleName} cannot be found.`,
        matched: { kind: "not found", code: "NoSuchEntityException" },
      }),
    );

    await expect(attachment.read!(key)).rejects.toSatisfy(
      ResourceNotFoundError.is,
    );
  });

  it("reports a list that AWS asks to retry as pending", async () => {
    vi.spyOn(iamClient(), "listAttachedRolePolicies").mockRejectedValue(
      new AwsUnavailableError({
        service: "iam",
        call: "ListAttachedRolePolicies",
        status: 500,
        code: "ServiceFailureException",
        message: "Internal failure",
        matched: { kind: "retry", code: "ServiceFailureException" },
      }),
    );

    await expect(attachment.read!(key)).rejects.toSatisfy(
      ResourceOperationPendingError.is,
    );
  });

  it("deletes an attachment that is gone without an error", async () => {
    vi.spyOn(iamClient(), "detachRolePolicy").mockRejectedValue(
      new AwsNotFoundError({
        service: "iam",
        call: "DetachRolePolicy",
        status: 404,
        code: "NoSuchEntityException",
        message: `Policy ${key.PolicyArn} was not found.`,
        matched: { kind: "not found", code: "NoSuchEntityException" },
      }),
    );

    await expect(attachment.delete(key, {} as any)).resolves.toBeUndefined();
  });

  it("reports a detach that AWS asks to retry as pending", async () => {
    vi.spyOn(iamClient(), "detachRolePolicy").mockRejectedValue(
      new AwsUnavailableError({
        service: "iam",
        call: "DetachRolePolicy",
        status: 500,
        code: "ServiceFailureException",
        message: "Internal failure",
        matched: { kind: "retry", code: "ServiceFailureException" },
      }),
    );

    await expect(attachment.delete(key, {} as any)).rejects.toSatisfy(
      ResourceOperationPendingError.is,
    );
  });
});
