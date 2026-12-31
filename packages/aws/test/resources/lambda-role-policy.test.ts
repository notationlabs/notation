import { afterEach, describe, expect, it, vi } from "vitest";
import { AwsNotFoundError } from "@notation/blueprints-aws-iam";
import { createPlan, type ReconcilerEvent } from "@notation/reconciler";
import { ResourceNotFoundError } from "@notation/resource";
import { MemoryStateBackend } from "@notation/state";
import { iamClient } from "src/resources/utils/aws-clients";
import {
  LambdaRolePolicy,
  type PolicyStatement,
} from "src/resources/lambda/lambda-role-policy";
import {
  LambdaIamRole,
  type LambdaIamRoleInstance,
} from "src/resources/lambda/lambda-role";
import { awsSession } from "../aws-session";

const orders: PolicyStatement = {
  Effect: "Allow",
  Action: ["sqs:ReceiveMessage"],
  Resource: "arn:aws:sqs:eu-west-2:123456789012:orders",
};

const refunds: PolicyStatement = {
  ...orders,
  Resource: "arn:aws:sqs:eu-west-2:123456789012:refunds",
};

function createPolicy(role = new LambdaIamRole("app-role")) {
  return new LambdaRolePolicy("app-role-policy", {
    config: { RoleName: "app-role", PolicyName: "app-role-policy" },
    dependencies: { role },
  });
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("LambdaRolePolicy document", () => {
  it("concatenates the contributed statements", async () => {
    const policy = createPolicy();
    policy.contribute({ PolicyDocument: { Statement: [orders] } });
    policy.contribute({ PolicyDocument: { Statement: [refunds] } });

    expect((await policy.getParams()).PolicyDocument).toEqual({
      Version: "2012-10-17",
      Statement: [orders, refunds],
    });
  });

  it("gives the same document whatever order the contributions arrive in", async () => {
    const first = createPolicy();
    first.contribute({ PolicyDocument: { Statement: [orders] } });
    first.contribute({ PolicyDocument: { Statement: [refunds] } });
    const second = createPolicy();
    second.contribute({ PolicyDocument: { Statement: [refunds] } });
    second.contribute({ PolicyDocument: { Statement: [orders] } });

    expect(await second.getParams()).toEqual(await first.getParams());
  });

  it("sends the document as JSON", async () => {
    const policy = createPolicy();
    policy.contribute({ PolicyDocument: { Statement: [orders] } });
    const put = vi.spyOn(iamClient(), "putRolePolicy").mockResolvedValue({});

    await policy.create(await policy.getParams());

    const input = put.mock.calls[0]![0];
    expect(JSON.parse(input.PolicyDocument)).toEqual({
      Version: "2012-10-17",
      Statement: [orders],
    });
  });

  it("replaces the whole document on update, so a removed statement is removed", async () => {
    const policy = createPolicy();
    policy.contribute({ PolicyDocument: { Statement: [orders] } });
    const params = await policy.getParams();
    const put = vi.spyOn(iamClient(), "putRolePolicy").mockResolvedValue({});

    await policy.update!(
      { RoleName: "app-role", PolicyName: "app-role-policy" },
      { PolicyDocument: params.PolicyDocument } as typeof params,
      params,
      {} as any,
    );

    const input = put.mock.calls[0]![0];
    expect(JSON.parse(input.PolicyDocument).Statement).toEqual([orders]);
  });

  it("does not send a document with no statements", async () => {
    const policy = createPolicy();
    policy.contribute({ PolicyDocument: { Statement: [] } });
    const put = vi.spyOn(iamClient(), "putRolePolicy");

    await expect(policy.create(await policy.getParams())).rejects.toThrow(
      "Role policy app-role-policy has no statements",
    );
    expect(put).not.toHaveBeenCalled();
  });

  const role = new LambdaIamRole("app-role");
  const declare = (config: object) => () =>
    new LambdaRolePolicy("app-role-policy", {
      config: { RoleName: "app-role", ...config } as any,
      dependencies: { role },
    });
  const withStatement = (statement: object) => ({
    PolicyDocument: { Statement: [{ ...orders, ...statement }] },
  });
  // The document as JSON, without the characters of `Id`.
  const emptyLength = JSON.stringify({ Id: "", Statement: [orders] }).length;
  const ofLength = (length: number) => ({
    PolicyDocument: {
      Id: "a".repeat(length - emptyLength),
      Statement: [orders],
    },
  });

  it.each([
    ["an empty name", "PolicyName", { PolicyName: "" }],
    ["a name with a space", "PolicyName", { PolicyName: "a b" }],
    ["a name with a slash", "PolicyName", { PolicyName: "a/b" }],
    ["a name of 129 characters", "PolicyName", { PolicyName: "a".repeat(129) }],
    [
      "a statement with a principal",
      "PolicyDocument",
      withStatement({ Principal: "*" }),
    ],
    [
      "a Sid with a character other than a letter or digit",
      "PolicyDocument",
      withStatement({ Sid: "read-orders" }),
    ],
    [
      "a statement with a character above U+00FF",
      "PolicyDocument",
      withStatement({ Resource: "arn:aws:s3:::\u20AC" }),
    ],
    [
      "an Id with a character above U+00FF",
      "PolicyDocument",
      { PolicyDocument: { Id: "\u0100", Statement: [orders] } },
    ],
    ["a document of 10,241 characters", "PolicyDocument", ofLength(10_241)],
  ])("refuses %s when it is declared", (_, field, config) => {
    expect(declare(config)).toThrow(`Invalid ${field}`);
  });

  it.each([
    ["every kind of character in a name", { PolicyName: "Aa1_+=,.@-" }],
    ["a name of 128 characters", { PolicyName: "a".repeat(128) }],
    ["a Sid of letters and digits", withStatement({ Sid: "ReadOrders1" })],
    ["characters up to U+00FF", withStatement({ Resource: "\u00E9\u00FF" })],
    ["a document of 10,240 characters", ofLength(10_240)],
    [
      "a longer document whose excess is white space",
      {
        PolicyDocument: {
          Id: "a b".padEnd(10_300, " "),
          Statement: [orders],
        },
      },
    ],
  ])("accepts %s", (_, config) => {
    expect(declare(config)).not.toThrow();
  });
});

describe("LambdaRolePolicy plan", () => {
  // The role isn't deployed yet, so plan doesn't know its ARN.
  const planWith = (
    statement: (role: LambdaIamRoleInstance) => PolicyStatement,
  ) => {
    const role = new LambdaIamRole("app-role");
    const policy = createPolicy(role);
    policy.contribute({
      PolicyDocument: {
        Statement: [
          { ...orders, Resource: role.outputRef("Arn") },
          statement(role),
        ],
      },
    });
    return createPlan({
      ...awsSession,
      app: "app",
      stage: "test",
      resources: [role, policy],
      state: new MemoryStateBackend(),
    });
  };

  it("refuses a Sid in a statement whose resource isn't known yet", async () => {
    await expect(
      planWith((role) => ({
        ...orders,
        Sid: "read-orders",
        Resource: role.outputRef("Arn"),
      })),
    ).rejects.toThrow("Statement.1.Sid: Expected only letters and digits");
  });

  it("refuses a character when another statement's resource isn't known yet", async () => {
    await expect(
      planWith(() => ({ ...orders, Resource: "arn:aws:s3:::\u20AC" })),
    ).rejects.toThrow("Expected only characters up to U+00FF");
  });

  it("accepts statements that IAM accepts", async () => {
    await expect(planWith(() => orders)).resolves.toBeDefined();
  });
});

describe("LambdaRolePolicy drift detection", () => {
  async function planUnchanged(
    document: unknown,
    emit?: (event: ReconcilerEvent) => void,
  ) {
    vi.spyOn(iamClient(), "getRolePolicy").mockResolvedValue({
      RoleName: "app-role",
      PolicyName: "app-role-policy",
      PolicyDocument: encodeURIComponent(JSON.stringify(document)),
    });
    const role = new LambdaIamRole("app-role");
    const policy = createPolicy(role);
    policy.contribute({ PolicyDocument: { Statement: [orders] } });
    const params = await policy.getParams();
    const plan = await createPlan({
      ...awsSession,
      emit,
      app: "app",
      stage: "test",
      resources: [role, policy],
      state: new MemoryStateBackend({
        "aws:lambda-role-policy:app-role-policy": {
          version: 1,
          id: "aws:lambda-role-policy:app-role-policy",
          type: LambdaRolePolicy.type,
          provider: "test",
          config: { RoleName: "app-role", PolicyName: "app-role-policy" },
          params,
          output: params,
          lastOperation: "create",
          lastOperationAt: "2026-10-30T00:00:00.000Z",
        },
      }),
    });
    return plan.nodes.find(
      (node) => node.id === "aws:lambda-role-policy:app-role-policy",
    );
  }

  it("does not report an unchanged document as drifted", async () => {
    const node = await planUnchanged({
      Version: "2012-10-17",
      Statement: [orders],
    });
    expect(node).toMatchObject({ decision: "noop" });
  });

  it("reports a changed document as drift to update", async () => {
    const node = await planUnchanged({
      Version: "2012-10-17",
      Statement: [refunds],
    });
    expect(node).toMatchObject({ decision: "drift-update" });
  });

  it("reads a document that uses the wider IAM policy grammar", async () => {
    const node = await planUnchanged({
      Version: "2008-10-17",
      Statement: {
        Effect: "Deny",
        NotAction: "sqs:*",
        NotResource: ["arn:aws:sqs:eu-west-2:123456789012:orders"],
        Condition: {
          Bool: { "aws:SecureTransport": false },
          NumericLessThan: { "s3:max-keys": 10 },
        },
      },
    });
    expect(node).toMatchObject({ decision: "drift-update" });
  });

  it("warns about a statement that has both Action and NotAction, and plans an update to correct it", async () => {
    const events: ReconcilerEvent[] = [];
    const node = await planUnchanged(
      {
        Version: "2012-10-17",
        Statement: [{ ...orders, NotAction: "sqs:DeleteMessage" }],
      },
      (event) => void events.push(event),
    );
    expect(node).toMatchObject({ decision: "drift-update" });
    expect(events).toContainEqual(
      expect.objectContaining({
        event: "reconciler.read.invalid-value",
        resourceId: "aws:lambda-role-policy:app-role-policy",
        field: "PolicyDocument",
      }),
    );
  });
});

describe("LambdaRolePolicy missing", () => {
  const key = { RoleName: "app-role", PolicyName: "app-role-policy" };
  const notFound = (call: string) =>
    new AwsNotFoundError({
      service: "iam",
      call,
      status: 404,
      code: "NoSuchEntityException",
      message: "The role policy with name app-role-policy cannot be found.",
      matched: { kind: "not found", code: "NoSuchEntityException" },
    });

  it("reports a missing policy as not found", async () => {
    vi.spyOn(iamClient(), "getRolePolicy").mockRejectedValue(
      notFound("GetRolePolicy"),
    );

    await expect(createPolicy().read!(key)).rejects.toSatisfy(
      ResourceNotFoundError.is,
    );
  });

  it("deletes a policy that is gone without an error", async () => {
    vi.spyOn(iamClient(), "deleteRolePolicy").mockRejectedValue(
      notFound("DeleteRolePolicy"),
    );

    await expect(
      createPolicy().delete(key, {} as any),
    ).resolves.toBeUndefined();
  });
});
