import { afterEach, describe, expect, it, vi } from "vitest";
import {
  AwsAlreadyExistsError,
  AwsError,
  AwsNetworkError,
  AwsUnavailableError,
} from "@notation/blueprints-aws-lambda";
import {
  collectResourceGraph,
  OutputRef,
  ResourceAlreadyExistsError,
  ResourceCreationUnknownError,
  ResourceNotFoundError,
  ResourceOperationPendingError,
  SchemaStructureError,
  validateParams,
} from "@notation/resource";
import { LambdaPermission } from "src/resources/lambda/lambda-permission";
import { Api } from "src/resources/api-gateway/api";
import { statementId } from "src/resources/utils/statement-id";
import { lambdaError, mockLambda } from "./utils/lambda-client";

vi.mock("src/resources/context", () => ({
  getAwsAccountId: async () => "123456789012",
}));

const fn = {
  id: "lambda:orders",
  output: { FunctionName: "app--prod--orders" },
  schema: {},
  outputRef(name: "FunctionName") {
    return new OutputRef(this, [name]);
  },
} as any;
const key = { FunctionName: "app--prod--orders", StatementId: "events-daily" };

const permission = (
  config: Record<string, unknown> = {},
  id = "eventbridge-permission:daily",
) =>
  new LambdaPermission(id, {
    config: {
      Action: "lambda:InvokeFunction",
      Principal: "events.amazonaws.com",
      SourceArn: "arn:aws:events:us-west-2:123456789012:rule/daily",
      ...config,
    },
    dependencies: { lambda: fn },
  });

const notFound = (call: string) =>
  lambdaError(
    AwsError,
    call,
    {
      code: "ResourceNotFoundException",
      message: "The resource you requested does not exist.",
      status: 404,
    },
    { kind: "not found", code: "ResourceNotFoundException" },
  );

afterEach(() => {
  vi.restoreAllMocks();
});

describe("LambdaPermission", () => {
  it.each(["lambda:InvokeFunction", "lambda:*", "*"])(
    "accepts the action %s",
    (Action) => {
      expect(() => permission({ Action })).not.toThrow();
    },
  );

  it.each(["s3:GetObject", "lambda:Invoke*", "InvokeFunction"])(
    "rejects the action %s, which Lambda refuses",
    (Action) => {
      expect(() => permission({ Action })).toThrow("Expected a Lambda action");
    },
  );

  it.each([
    "orders",
    "lambda-permission:orders",
    "api-permission:shop:orders",
    "eventbridge-pattern-permission:orders",
  ])("keeps the original StatementId for %s", async (id) => {
    const declared = permission({}, id);
    expect(declared.id).toMatch(/^aws:/);
    expect((await declared.getParams()).StatementId).toBe(statementId(id));
  });

  it("takes the function name from the lambda and lets the service invoke it", async () => {
    expect(await permission().getParams()).toEqual({
      FunctionName: "app--prod--orders",
      Action: "lambda:InvokeFunction",
      StatementId: "eventbridge-permission_daily-b896f9ae98c7",
      Principal: "events.amazonaws.com",
      SourceArn: "arn:aws:events:us-west-2:123456789012:rule/daily",
    });
  });

  it("takes the Action from config", async () => {
    expect(
      (await permission({ Action: "lambda:InvokeFunctionUrl" }).getParams())
        .Action,
    ).toBe("lambda:InvokeFunctionUrl");
  });

  it("requires an Action", async () => {
    const resource = new LambdaPermission("p", {
      config: { Principal: "events.amazonaws.com" } as any,
      dependencies: { lambda: fn },
    });
    await expect(
      validateParams(resource, await resource.getParams(), "deploy"),
    ).rejects.toThrow(SchemaStructureError);
  });

  it("can be declared without a SourceArn", async () => {
    const params = await new LambdaPermission("p", {
      config: {
        Action: "lambda:InvokeFunction",
        Principal: "events.amazonaws.com",
      },
      dependencies: { lambda: fn },
    }).getParams();
    expect(params).not.toHaveProperty("SourceArn");
  });

  it("places the source's output ref as its SourceArn", async () => {
    let held!: InstanceType<typeof LambdaPermission>;
    let api!: InstanceType<typeof Api>;
    await collectResourceGraph(() => {
      api = new Api("api", { config: { ProtocolType: "HTTP" } });
      held = new LambdaPermission("p", {
        config: {
          Action: "lambda:InvokeFunction",
          Principal: "apigateway.amazonaws.com",
          SourceArn: api.outputRef("ExecuteApiSourceArn"),
        },
        dependencies: { lambda: fn },
      });
    });
    expect(held.getDependencies()).toContain(api);

    api.setOutput({
      ExecuteApiSourceArn: "arn:aws:execute-api:us-west-2:1:abc/*/*",
    } as any);
    expect((await held.getParams()).SourceArn).toBe(
      "arn:aws:execute-api:us-west-2:1:abc/*/*",
    );
  });

  it("reads its statement from the function's policy", async () => {
    mockLambda({
      getPolicy: () => ({
        Policy: JSON.stringify({
          Statement: [
            { Sid: "other", Action: "lambda:InvokeFunction" },
            {
              Sid: "events-daily",
              Effect: "Allow",
              Principal: { Service: "events.amazonaws.com" },
              Action: "lambda:InvokeFunction",
              Resource: "arn:aws:lambda:us-west-2:123456789012:function:orders",
              Condition: {
                ArnLike: {
                  "AWS:SourceArn":
                    "arn:aws:events:us-west-2:123456789012:rule/daily",
                },
              },
            },
          ],
        }),
      }),
    });

    expect(await permission().read!(key)).toMatchObject({
      Action: "lambda:InvokeFunction",
      Principal: "events.amazonaws.com",
      SourceArn: "arn:aws:events:us-west-2:123456789012:rule/daily",
    });
  });

  it("reads a statement that is not in the policy as not found", async () => {
    mockLambda({
      getPolicy: () => ({ Policy: JSON.stringify({ Statement: [] }) }),
    });
    await expect(permission().read!(key)).rejects.toSatisfy(
      ResourceNotFoundError.is,
    );
  });

  it("reads a function with no policy as not found", async () => {
    mockLambda({
      getPolicy: () => {
        throw notFound("GetPolicy");
      },
    });
    await expect(permission().read!(key)).rejects.toSatisfy(
      ResourceNotFoundError.is,
    );
  });

  it("deletes a statement that is already gone", async () => {
    mockLambda({
      removePermission: () => {
        throw notFound("RemovePermission");
      },
    });
    await expect(permission().delete(key, {} as any)).resolves.toBeUndefined();
  });

  it("reports a create that gets no answer as unknown", async () => {
    mockLambda({
      addPermission: () => {
        throw new AwsNetworkError({
          service: "lambda",
          call: "AddPermission",
          message: "AddPermission failed before AWS answered: socket hang up",
        });
      },
    });
    await expect(
      permission().create(await permission().getParams()),
    ).rejects.toSatisfy(ResourceCreationUnknownError.is);
  });

  it("reports a statement that already exists as ResourceAlreadyExistsError", async () => {
    mockLambda({
      addPermission: () => {
        throw lambdaError(
          AwsAlreadyExistsError,
          "AddPermission",
          {
            code: "ResourceConflictException",
            message:
              "The statement id (api-permission) provided already exists. Please provide a new statement id, or remove the existing statement.",
            status: 409,
          },
          { kind: "already exists", code: "ResourceConflictException" },
        );
      },
    });
    await expect(
      permission().create(await permission().getParams()),
    ).rejects.toSatisfy(ResourceAlreadyExistsError.is);
  });

  it("retries a create while the function is being changed", async () => {
    mockLambda({
      addPermission: () => {
        throw lambdaError(
          AwsUnavailableError,
          "AddPermission",
          {
            code: "ResourceConflictException",
            message: "The operation cannot be performed at this time.",
            status: 409,
          },
          { kind: "retry", code: "ResourceConflictException" },
        );
      },
    });
    await expect(
      permission().create(await permission().getParams()),
    ).rejects.toSatisfy(ResourceOperationPendingError.is);
  });

  it("adds the statement to the function's policy with the params", async () => {
    const calls = mockLambda();
    const params = await permission().getParams();

    await permission().create(params);

    expect(calls).toEqual([{ method: "addPermission", input: params }]);
  });
});

describe("statementId", () => {
  it("keeps an ID that Lambda accepts", () => {
    expect(statementId("api-permission_todos")).toBe("api-permission_todos");
  });

  it("replaces characters that Lambda doesn't allow, and ends the ID with a hash", () => {
    expect(statementId("api-permission:todo-api:todos")).toBe(
      "api-permission_todo-api_todos-54afaaeaf3ac",
    );
  });

  it("gives different IDs to two IDs that differ only in a replaced character", () => {
    expect(statementId("p:a.b")).not.toBe(statementId("p:a_b"));
    expect(statementId("p:a_b")).not.toBe("p_a_b");
  });

  it("cuts an ID longer than 100 characters, and ends it with a hash", () => {
    const long = `api-permission:${"a".repeat(64)}:${"b".repeat(64)}`;
    const other = `api-permission:${"a".repeat(64)}:${"c".repeat(64)}`;

    expect(statementId(long)).toHaveLength(100);
    expect(statementId(long)).toMatch(/^[0-9A-Za-z_-]+$/);
    expect(statementId(long)).not.toBe(statementId(other));
  });
});
