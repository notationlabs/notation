import { afterEach, describe, expect, it, vi } from "vitest";
import {
  AwsAlreadyExistsError,
  AwsError,
  AwsNetworkError,
  AwsNotFoundError,
  type GetRoleOutput,
} from "@notation/blueprints-aws-iam";
import { createPlan } from "@notation/reconciler";
import {
  ResourceAlreadyExistsError,
  ResourceCreationUnknownError,
  ResourceNotFoundError,
  type DurableObject,
} from "@notation/resource";
import { MemoryStateBackend } from "@notation/state";
import { iamClient } from "src/resources/utils/aws-clients";
import { LambdaIamRole } from "src/resources/lambda/lambda-role";
import { lambdaTrustPolicy } from "src/resources/templates/iam.policy";

const boundaryArn = "arn:aws:iam::123456789012:policy/boundary";

// GetRole returns the trust policy URL-encoded (RFC 3986), the boundary as an
// object, and fields the role was never configured with.
function getRoleResponse(
  overrides: Partial<GetRoleOutput["Role"]> = {},
): GetRoleOutput {
  return {
    Role: {
      Path: "/",
      RoleName: "app-role",
      RoleId: "AROAEXAMPLEID",
      Arn: "arn:aws:iam::123456789012:role/app-role",
      CreateDate: new Date("2026-07-22T00:00:00.000Z"),
      AssumeRolePolicyDocument: encodeURIComponent(
        JSON.stringify(lambdaTrustPolicy),
      ),
      MaxSessionDuration: 3600,
      MaxSigninSessionDuration: 3600,
      PermissionsBoundary: {
        PermissionsBoundaryType: "Policy",
        PermissionsBoundaryArn: boundaryArn,
      },
      RoleLastUsed: {},
      ...overrides,
    },
  };
}

function mockGetRole(response: GetRoleOutput) {
  vi.spyOn(iamClient(), "getRole").mockResolvedValue(response);
}

const notFound = (call: string) =>
  new AwsNotFoundError({
    service: "iam",
    call,
    status: 404,
    code: "NoSuchEntityException",
    message: "The role with name app-role cannot be found.",
    matched: { kind: "not found", code: "NoSuchEntityException" },
  });

// Plans a role whose state matches its config, as after a successful create.
async function planUnchangedRole(config: DurableObject) {
  const role = new LambdaIamRole("role", { config: config as any });
  const params = { ...(await role.getParams()), RoleName: "app-role" };
  const plan = await createPlan({
    app: "app",
    stage: "test",
    resources: [role],
    state: new MemoryStateBackend({
      role: {
        version: 1,
        id: "role",
        type: LambdaIamRole.type,
        provider: "test",
        config,
        params: JSON.parse(JSON.stringify(params)),
        output: JSON.parse(JSON.stringify(params)),
        lastOperation: "create",
        lastOperationAt: "2026-07-22T00:00:00.000Z",
      },
    }),
  });
  return plan.nodes[0];
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("LambdaIamRole drift detection", () => {
  it("does not report an unchanged role as drifted", async () => {
    mockGetRole(getRoleResponse());
    const node = await planUnchangedRole({});
    expect(node).toMatchObject({ decision: "noop" });
  });

  it("does not report an unchanged permissions boundary as drifted", async () => {
    mockGetRole(getRoleResponse());
    const node = await planUnchangedRole({ PermissionsBoundary: boundaryArn });
    expect(node).toMatchObject({ decision: "noop" });
  });

  it("still detects a changed trust policy", async () => {
    const changed = {
      ...lambdaTrustPolicy,
      Statement: [
        {
          ...lambdaTrustPolicy.Statement[0],
          Principal: { Service: "edgelambda.amazonaws.com" },
        },
      ],
    };
    mockGetRole(
      getRoleResponse({
        AssumeRolePolicyDocument: encodeURIComponent(JSON.stringify(changed)),
      }),
    );
    const node = await planUnchangedRole({});
    expect(node).toMatchObject({
      decision: "drift-replace",
      replaceFields: [{ name: "AssumeRolePolicyDocument", known: true }],
    });
  });

  it("still detects a changed permissions boundary", async () => {
    mockGetRole(
      getRoleResponse({
        PermissionsBoundary: {
          PermissionsBoundaryType: "Policy",
          PermissionsBoundaryArn: "arn:aws:iam::123456789012:policy/other",
        },
      }),
    );
    const node = await planUnchangedRole({ PermissionsBoundary: boundaryArn });
    expect(node).toMatchObject({
      decision: "drift-replace",
      replaceFields: [{ name: "PermissionsBoundary", known: true }],
    });
  });
});

describe("LambdaIamRole create", () => {
  it("reports a role that already exists as ResourceAlreadyExistsError", async () => {
    vi.spyOn(iamClient(), "createRole").mockRejectedValue(
      new AwsAlreadyExistsError({
        service: "iam",
        call: "CreateRole",
        status: 409,
        code: "EntityAlreadyExistsException",
        message: "Role with name app-role already exists.",
        matched: {
          kind: "already exists",
          code: "EntityAlreadyExistsException",
        },
      }),
    );
    const role = new LambdaIamRole("role");

    await expect(
      role.create({ ...(await role.getParams()), RoleName: "app-role" }),
    ).rejects.toSatisfy(ResourceAlreadyExistsError.is);
  });

  it("reports a create that may have taken effect as unknown", async () => {
    vi.spyOn(iamClient(), "createRole").mockRejectedValue(
      new AwsNetworkError({
        service: "iam",
        call: "CreateRole",
        message: "CreateRole failed before AWS answered: socket hang up",
      }),
    );
    const role = new LambdaIamRole("role");

    await expect(
      role.create({ ...(await role.getParams()), RoleName: "app-role" }),
    ).rejects.toSatisfy(ResourceCreationUnknownError.is);
  });
});

describe("LambdaIamRole result", () => {
  it("returns the declared fields", async () => {
    mockGetRole(
      getRoleResponse({
        RoleLastUsed: {
          LastUsedDate: new Date("2026-07-23T00:00:00.000Z"),
          Region: "eu-west-2",
        },
        Tags: [{ Key: "team", Value: "platform" }],
      }),
    );
    const role = new LambdaIamRole("role");

    const result = role.toResult(await role.read!({ RoleName: "app-role" }));

    expect(result).toMatchObject({
      CreateDate: new Date("2026-07-22T00:00:00.000Z"),
      RoleLastUsed: {
        LastUsedDate: new Date("2026-07-23T00:00:00.000Z"),
        Region: "eu-west-2",
      },
    });
    expect(result).not.toHaveProperty("Tags");
  });
});

describe("LambdaIamRole read", () => {
  it("reports a missing role as not found", async () => {
    vi.spyOn(iamClient(), "getRole").mockRejectedValue(notFound("GetRole"));
    const role = new LambdaIamRole("role");

    await expect(role.read!({ RoleName: "app-role" })).rejects.toSatisfy(
      ResourceNotFoundError.is,
    );
  });

  it("fails a read that AWS refused with its error unchanged", async () => {
    const error = new AwsError({
      service: "iam",
      call: "GetRole",
      status: 403,
      code: "AccessDenied",
      message: "not authorized",
    });
    vi.spyOn(iamClient(), "getRole").mockRejectedValue(error);
    const role = new LambdaIamRole("role");

    await expect(role.read!({ RoleName: "app-role" })).rejects.toBe(error);
  });
});

describe("LambdaIamRole update", () => {
  it("sends the changed fields to UpdateRole", async () => {
    const updateRole = vi
      .spyOn(iamClient(), "updateRole")
      .mockResolvedValue({});
    const role = new LambdaIamRole("role");

    await role.update!(
      { RoleName: "app-role" },
      { Description: "orders" } as any,
      {} as any,
      {} as any,
    );

    expect(updateRole).toHaveBeenCalledWith({
      RoleName: "app-role",
      Description: "orders",
    });
  });
});

describe("LambdaIamRole delete", () => {
  it("deletes a role that is gone without an error", async () => {
    vi.spyOn(iamClient(), "deleteRole").mockRejectedValue(
      notFound("DeleteRole"),
    );
    const role = new LambdaIamRole("role");

    await expect(
      role.delete({ RoleName: "app-role" }, {} as any),
    ).resolves.toBeUndefined();
  });
});
