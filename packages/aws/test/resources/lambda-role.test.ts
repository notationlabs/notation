import { afterEach, describe, expect, it, vi } from "vitest";
import {
  AwsAlreadyExistsError,
  AwsError,
  AwsNetworkError,
  AwsNotFoundError,
  AwsPreconditionError,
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
import { awsSession } from "../aws-session";

const boundaryArn = "arn:aws:iam::123456789012:policy/boundary";

// GetRole returns the trust policy URL-encoded (RFC 3986), and fields the role
// was never configured with.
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
      RoleLastUsed: {},
      ...overrides,
    },
  };
}

function mockGetRole(response: GetRoleOutput) {
  vi.spyOn(iamClient(), "getRole").mockResolvedValue(response);
}

const withBoundary = {
  PermissionsBoundary: {
    PermissionsBoundaryType: "Policy" as const,
    PermissionsBoundaryArn: boundaryArn,
  },
};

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
    ...awsSession,
    app: "app",
    stage: "test",
    resources: [role],
    state: new MemoryStateBackend({
      "aws:lambda-role:role": {
        version: 1,
        id: "aws:lambda-role:role",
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
    mockGetRole(getRoleResponse(withBoundary));
    const node = await planUnchangedRole({ PermissionsBoundary: boundaryArn });
    expect(node).toMatchObject({ decision: "noop" });
  });

  it('does not report a description that was cleared to "" as drifted', async () => {
    mockGetRole(getRoleResponse({ Description: "" }));
    const node = await planUnchangedRole({});
    expect(node).toMatchObject({ decision: "noop" });
  });

  it("removes a permissions boundary added outside notation", async () => {
    mockGetRole(getRoleResponse(withBoundary));
    const node = await planUnchangedRole({});
    expect(node).toMatchObject({
      decision: "drift-update",
      diff: { updated: { PermissionsBoundary: null } },
    });
  });

  it("clears a description added outside notation", async () => {
    mockGetRole(getRoleResponse({ Description: "set by hand" }));
    const node = await planUnchangedRole({});
    expect(node).toMatchObject({
      decision: "drift-update",
      diff: { updated: { Description: "" } },
    });
  });

  it("updates a changed trust policy in place", async () => {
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
    expect(node).toMatchObject({ decision: "drift-update" });
    expect(node).not.toHaveProperty("replaceFields");
  });

  it("updates a changed permissions boundary in place", async () => {
    mockGetRole(
      getRoleResponse({
        PermissionsBoundary: {
          PermissionsBoundaryType: "Policy",
          PermissionsBoundaryArn: "arn:aws:iam::123456789012:policy/other",
        },
      }),
    );
    const node = await planUnchangedRole({ PermissionsBoundary: boundaryArn });
    expect(node).toMatchObject({ decision: "drift-update" });
    expect(node).not.toHaveProperty("replaceFields");
  });
});

describe("LambdaIamRole config change", () => {
  /**
   * Plans a role whose state records the params `previous`, against config
   * `next`.
   */
  async function planConfigChange(
    previous: DurableObject,
    next: DurableObject,
  ) {
    const role = new LambdaIamRole("role", { config: next as any });
    const params = {
      ...(await role.getParams()),
      RoleName: "app-role",
      ...previous,
    };
    const plan = await createPlan({
      ...awsSession,
      app: "app",
      stage: "test",
      resources: [role],
      state: new MemoryStateBackend({
        "aws:lambda-role:role": {
          version: 1,
          id: "aws:lambda-role:role",
          type: LambdaIamRole.type,
          provider: "test",
          config: previous,
          params: JSON.parse(JSON.stringify(params)),
          output: JSON.parse(JSON.stringify(params)),
          lastOperation: "create",
          lastOperationAt: "2026-07-22T00:00:00.000Z",
        },
      }),
    });
    return plan.nodes[0];
  }

  it("clears a description that config no longer sets", async () => {
    const node = await planConfigChange({ Description: "orders" }, {});
    expect(node).toMatchObject({
      decision: "update",
      diff: { updated: { Description: "" } },
    });
  });

  it("sets the session duration back to 3600 when config no longer sets it", async () => {
    const node = await planConfigChange({ MaxSessionDuration: 7200 }, {});
    expect(node).toMatchObject({
      decision: "update",
      diff: { updated: { MaxSessionDuration: 3600 } },
    });
  });

  // A role created without a path has the path "/".
  it.each([
    ["adds", {}, { Path: "/" }],
    ["removes", { Path: "/" }, {}],
  ])('keeps the role when config %s the path "/"', async (_, before, after) => {
    mockGetRole(getRoleResponse());
    const node = await planConfigChange(before, after);
    expect(node).toMatchObject({ decision: "noop" });
  });

  it("replaces the role when config changes its path", async () => {
    mockGetRole(getRoleResponse());
    const node = await planConfigChange({}, { Path: "/orders/" });
    expect(node).toMatchObject({ replaceFields: [{ name: "Path" }] });
  });
});

describe("LambdaIamRole config", () => {
  const declare = (config: DurableObject) => () =>
    new LambdaIamRole("role", { config: config as any });
  const policyArn = "arn:aws:iam::123456789012:policy/";

  it.each([
    ["Path", "an empty path", ""],
    ["Path", "a path without a leading slash", "orders/"],
    ["Path", "a path without a trailing slash", "/orders"],
    ["Path", "a path with a space", "/or ders/"],
    ["Path", "a path with a character that IAM refuses", "/or:ders/"],
    ["Path", "a path of 513 characters", `/${"a".repeat(511)}/`],
    ["Description", "a description of 1,001 characters", "a".repeat(1001)],
    ["Description", "a description with an emoji", "orders \u{1F600}"],
    ["Description", "a description with U+0080", "orders \u0080"],
    ["MaxSessionDuration", "3599 seconds", 3599],
    ["MaxSessionDuration", "43201 seconds", 43201],
    ["MaxSessionDuration", "a fraction of a second", 3600.5],
    ["PermissionsBoundary", "a boundary that isn't an ARN", "boundary"],
    [
      "PermissionsBoundary",
      "the ARN of a role as the boundary",
      "arn:aws:iam::123456789012:role/boundary",
    ],
    [
      "PermissionsBoundary",
      "a boundary of 2,049 characters",
      policyArn.padEnd(2049, "a"),
    ],
  ])("refuses as %s %s when it is declared", (field, _, value) => {
    expect(declare({ [field]: value })).toThrow(`Invalid ${field}`);
  });

  it.each([
    ["Path", "/"],
    ["Path", "/Team1/a+b,c-d.e=f@g_h/"],
    ["Path", `/${"a".repeat(510)}/`],
    ["Description", ""],
    ["Description", "a".repeat(1000)],
    ["Description", "tab\tline\r\n\u00A1 \u00FF"],
    ["MaxSessionDuration", 3600],
    ["MaxSessionDuration", 43200],
    ["PermissionsBoundary", null],
    ["PermissionsBoundary", "arn:aws:iam::aws:policy/ReadOnlyAccess"],
    ["PermissionsBoundary", policyArn.padEnd(2048, "a")],
  ])("accepts as %s %j", (field, value) => {
    expect(declare({ [field]: value })).not.toThrow();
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

  it("sets a changed trust policy with UpdateAssumeRolePolicy alone", async () => {
    const iam = iamClient();
    const updateRole = vi.spyOn(iam, "updateRole").mockResolvedValue({});
    const updateAssumeRolePolicy = vi
      .spyOn(iam, "updateAssumeRolePolicy")
      .mockResolvedValue({});
    const role = new LambdaIamRole("role");
    const params = { ...(await role.getParams()), RoleName: "app-role" };

    await role.update!(
      { RoleName: "app-role" },
      { AssumeRolePolicyDocument: params.AssumeRolePolicyDocument } as any,
      params as any,
      {} as any,
    );

    expect(updateAssumeRolePolicy).toHaveBeenCalledWith({
      RoleName: "app-role",
      PolicyDocument: JSON.stringify(lambdaTrustPolicy),
    });
    expect(updateRole).not.toHaveBeenCalled();
  });

  it("sets a changed permissions boundary with PutRolePermissionsBoundary", async () => {
    const putRolePermissionsBoundary = vi
      .spyOn(iamClient(), "putRolePermissionsBoundary")
      .mockResolvedValue({});
    const role = new LambdaIamRole("role");

    await role.update!(
      { RoleName: "app-role" },
      { PermissionsBoundary: boundaryArn } as any,
      { PermissionsBoundary: boundaryArn } as any,
      {} as any,
    );

    expect(putRolePermissionsBoundary).toHaveBeenCalledWith({
      RoleName: "app-role",
      PermissionsBoundary: boundaryArn,
    });
  });

  it("clears the description with UpdateRole and an empty string", async () => {
    const updateRole = vi
      .spyOn(iamClient(), "updateRole")
      .mockResolvedValue({});
    const role = new LambdaIamRole("role");

    await role.update!(
      { RoleName: "app-role" },
      { Description: "" } as any,
      { Description: "" } as any,
      {} as any,
    );

    expect(updateRole).toHaveBeenCalledWith({
      RoleName: "app-role",
      Description: "",
    });
  });

  it("succeeds when the role has no boundary to remove", async () => {
    vi.spyOn(iamClient(), "deleteRolePermissionsBoundary").mockRejectedValue(
      new AwsPreconditionError({
        service: "iam",
        call: "DeleteRolePermissionsBoundary",
        status: 404,
        code: "NoSuchEntityException",
        message: "Principal AROAEXAMPLEID does not have scope",
        matched: { kind: "refused", code: "NoSuchEntityException" } as any,
      }),
    );
    const role = new LambdaIamRole("role");

    await expect(
      role.update!(
        { RoleName: "app-role" },
        { PermissionsBoundary: null } as any,
        { PermissionsBoundary: null } as any,
        {} as any,
      ),
    ).resolves.toBeUndefined();
  });

  it("removes a permissions boundary that config no longer sets", async () => {
    const deleteRolePermissionsBoundary = vi
      .spyOn(iamClient(), "deleteRolePermissionsBoundary")
      .mockResolvedValue({});
    const role = new LambdaIamRole("role");

    await role.update!(
      { RoleName: "app-role" },
      { PermissionsBoundary: undefined } as any,
      {} as any,
      {} as any,
    );

    expect(deleteRolePermissionsBoundary).toHaveBeenCalledWith({
      RoleName: "app-role",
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
