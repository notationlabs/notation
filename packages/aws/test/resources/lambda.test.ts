import crypto from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  AwsAlreadyExistsError,
  AwsInvalidInputError,
  AwsUnavailableError,
} from "@notation/blueprints-aws-lambda";
import { createPlan, decideDriftAction } from "@notation/reconciler";
import { MemoryStateBackend } from "@notation/state";
import { fs } from "@notation/std/resources";
import { lambdaError, mockLambda } from "./utils/lambda-client";
import {
  LambdaFunction,
  type LambdaEnvironment,
  type LambdaFunctionInstance,
} from "src/resources/lambda/lambda";
import { LambdaIamRole } from "src/resources/lambda/lambda-role";
import {
  credentialMarker,
  ResourceAlreadyExistsError,
  ResourceNotFoundError,
  ResourceOperationPendingError,
  type DurableObject,
} from "@notation/resource";
import { awsSession } from "../aws-session";

afterEach(() => {
  vi.restoreAllMocks();
});

/**
 * Returns a GetFunction response for an Active function with no update in
 * progress.
 */
function settled(configuration: Record<string, unknown> = {}) {
  return {
    Configuration: {
      FunctionName: "app",
      FunctionArn: "arn:aws:lambda:eu-west-2:123456789012:function:app",
      State: "Active",
      LastUpdateStatus: "Successful",
      RevisionId: "rev-1",
      SnapStart: { ApplyOn: "None", OptimizationStatus: "Off" },
      ...configuration,
    },
  };
}

it("reads VPC and SnapStart config in the shape they are configured in", async () => {
  mockLambda({
    getFunction: () =>
      settled({
        VpcConfig: {
          SubnetIds: ["subnet-1"],
          SecurityGroupIds: ["sg-1"],
          VpcId: "vpc-1",
          Ipv6AllowedForDualStack: false,
        },
        SnapStart: { ApplyOn: "PublishedVersions", OptimizationStatus: "On" },
      }),
  });

  const lambda = new LambdaFunction("app", {
    config: {} as any,
    dependencies: {} as any,
  });
  const result = (await lambda.read!(
    { FunctionName: "app" },
    {} as any,
  )) as Record<string, unknown>;

  expect(result.VpcConfig).toEqual({
    SubnetIds: ["subnet-1"],
    SecurityGroupIds: ["sg-1"],
  });
  expect(result.SnapStart).toEqual({ ApplyOn: "PublishedVersions" });
});

it("reads Ipv6AllowedForDualStack false only when config sets it", async () => {
  mockLambda({
    getFunction: () =>
      settled({
        VpcConfig: {
          SubnetIds: ["subnet-1"],
          SecurityGroupIds: ["sg-1"],
          VpcId: "vpc-1",
          Ipv6AllowedForDualStack: false,
        },
      }),
  });

  const lambda = new LambdaFunction("app", {
    config: {} as any,
    dependencies: {} as any,
  });
  const result = (await lambda.read!(
    { FunctionName: "app" },
    {} as any,
    {
      VpcConfig: {
        SubnetIds: ["subnet-1"],
        SecurityGroupIds: ["sg-1"],
        Ipv6AllowedForDualStack: false,
      },
    } as any,
  )) as Record<string, unknown>;

  expect(result.VpcConfig).toEqual({
    SubnetIds: ["subnet-1"],
    SecurityGroupIds: ["sg-1"],
    Ipv6AllowedForDualStack: false,
  });
});

it("reads no VPC when the VpcConfig that Lambda returns after a removal has empty lists", async () => {
  mockLambda({
    getFunction: () =>
      settled({
        VpcConfig: {
          SubnetIds: [],
          SecurityGroupIds: [],
          VpcId: "",
          Ipv6AllowedForDualStack: false,
        },
      }),
  });

  const lambda = new LambdaFunction("app", {
    config: {} as any,
    dependencies: {} as any,
  });
  const result = (await lambda.read!(
    { FunctionName: "app" },
    {} as any,
  )) as Record<string, unknown>;

  expect(result.VpcConfig).toBeUndefined();
});

it("reads each layer's ARN, its tags and its code signing configuration", async () => {
  const layer = "arn:aws:lambda:eu-west-2:123456789012:layer:deps:1";
  const signing =
    "arn:aws:lambda:eu-west-2:123456789012:code-signing-config:csc-1";
  mockLambda({
    getFunction: () => ({
      ...settled({ Layers: [{ Arn: layer, CodeSize: 10 }] }),
      Tags: { team: "web" },
    }),
    getFunctionCodeSigningConfig: () => ({
      FunctionName: "app",
      CodeSigningConfigArn: signing,
    }),
  });

  const lambda = new LambdaFunction("app", {
    config: {} as any,
    dependencies: {} as any,
  });

  await expect(
    lambda.read!({ FunctionName: "app" }, {} as any),
  ).resolves.toMatchObject({
    Layers: [layer],
    Tags: { team: "web" },
    CodeSigningConfigArn: signing,
  });
});

describe("Lambda read while the function changes", () => {
  const lambda = new LambdaFunction("app", {
    config: {} as any,
    dependencies: {} as any,
  });

  it.each([
    ["is being created", { State: "Pending" }],
    ["is being updated", { LastUpdateStatus: "InProgress" }],
  ])("waits while the function %s", async (_, configuration) => {
    mockLambda({ getFunction: () => settled(configuration) });

    await expect(
      lambda.read!({ FunctionName: "app" }, {} as any),
    ).rejects.toBeInstanceOf(ResourceOperationPendingError);
  });

  it("reads the configuration of a function that is Inactive after being idle", async () => {
    mockLambda({
      getFunction: () =>
        settled({
          State: "Inactive",
          StateReasonCode: "Idle",
          Description: "orders",
        }),
    });

    await expect(
      lambda.read!({ FunctionName: "app" }, {} as any),
    ).resolves.toMatchObject({ Description: "orders" });
  });

  it("fails when the function failed to create", async () => {
    mockLambda({
      getFunction: () =>
        settled({ State: "Failed", StateReason: "Subnet out of IPs" }),
    });

    await expect(
      lambda.read!({ FunctionName: "app" }, {} as any),
    ).rejects.toThrow(
      "Lambda function app failed to create: Subnet out of IPs",
    );
  });

  it("fails when the last update failed", async () => {
    mockLambda({
      getFunction: () =>
        settled({
          LastUpdateStatus: "Failed",
          LastUpdateStatusReason: "KMS key is disabled",
        }),
    });

    await expect(
      lambda.read!({ FunctionName: "app" }, {} as any),
    ).rejects.toThrow(
      "The last update of Lambda function app failed: KMS key is disabled",
    );
  });

  it("reads a function that is gone as not found", async () => {
    mockLambda({
      getFunction: () => {
        throw lambdaError(
          AwsInvalidInputError,
          "GetFunction",
          {
            code: "ResourceNotFoundException",
            message: "Function not found",
            status: 404,
          },
          { kind: "not found", code: "ResourceNotFoundException" },
        );
      },
    });

    await expect(
      lambda.read!({ FunctionName: "app" }, {} as any),
    ).rejects.toSatisfy(ResourceNotFoundError.is);
  });
});

describe("Lambda config values", () => {
  function declare(config: Record<string, unknown>) {
    return () =>
      new LambdaFunction("app", {
        config: {
          FunctionName: "app",
          ...config,
        } as any,
        dependencies: {} as any,
      });
  }

  it("rejects a memory size that is not a number when the function is declared", () => {
    expect(declare({ MemorySize: Number(undefined) })).toThrow(
      expect.objectContaining({
        _tag: "ValueValidationError",
        field: "MemorySize",
        point: "declaration",
      }),
    );
  });

  it("rejects a runtime that Lambda does not have", () => {
    expect(declare({ Runtime: "nodejs99.x" })).toThrow(/Runtime/);
  });

  it("rejects an architecture that Lambda does not have", () => {
    expect(declare({ Architectures: ["arm32"] })).toThrow(/Architectures/);
  });

  const layer = (name: string, version = 1) =>
    `arn:aws:lambda:eu-west-2:123456789012:layer:${name}:${version}`;
  const tags = (count: number) =>
    Object.fromEntries(Array.from({ length: count }, (_, i) => [`t${i}`, ""]));

  it.each([
    ["Architectures", ["arm64", "x86_64"]],
    ["Description", "a".repeat(257)],
    ["Environment", { Variables: { A: "1" } }],
    ["Environment", { Variables: { "a-b": "1" } }],
    ["Environment", { Variables: { _AB: "1" } }],
    ["EphemeralStorage", { Size: 511 }],
    ["EphemeralStorage", { Size: 10_241 }],
    ["Layers", ["a", "b", "c", "d", "e", "f"].map((name) => layer(name))],
    ["Layers", [layer("a", 1), layer("a", 2)]],
    ["LoggingConfig", { ApplicationLogLevel: "INFO" }],
    ["LoggingConfig", { LogFormat: "Text", SystemLogLevel: "WARN" }],
    ["MemorySize", 127],
    ["MemorySize", 10_241],
    ["Tags", { "AWS:team": "web" }],
    ["Tags", { ["k".repeat(129)]: "" }],
    ["Tags", { team: "v".repeat(257) }],
    ["Tags", tags(51)],
    ["Timeout", 0],
    ["Timeout", 1_801],
    ["VpcConfig", { SubnetIds: ["subnet-1"] }],
    ["VpcConfig", { SubnetIds: [], SecurityGroupIds: ["sg-1"] }],
  ])("rejects %s %j, which Lambda refuses", (field, value) => {
    expect(declare({ [field]: value })).toThrow(
      expect.objectContaining({ _tag: "ValueValidationError", field }),
    );
  });

  it("accepts values at Lambda's limits", () => {
    expect(
      declare({
        Description: "a".repeat(256),
        Environment: { Variables: { AB: "" } },
        EphemeralStorage: { Size: 10_240 },
        Layers: ["a", "b", "c", "d", "e"].map((name) => layer(name)),
        LoggingConfig: { LogFormat: "JSON", ApplicationLogLevel: "TRACE" },
        MemorySize: 10_240,
        Tags: { ...tags(49), ["k".repeat(128)]: "v".repeat(256) },
        Timeout: 1_800,
        VpcConfig: { SubnetIds: [], SecurityGroupIds: [] },
      }),
    ).not.toThrow();
  });

  it("accepts valid config", () => {
    expect(
      declare({
        MemorySize: 512,
        Runtime: "nodejs22.x",
        Architectures: ["arm64"],
        Environment: { Variables: { STAGE: "prod" } },
      }),
    ).not.toThrow();
  });
});

describe("Lambda code", () => {
  let directory: string;
  let filePath: string;

  beforeEach(async () => {
    directory = await mkdtemp(path.join(tmpdir(), "notation-lambda-code-"));
    filePath = path.join(directory, "handler.zip");
    await writeFile(filePath, "zip bytes");
  });

  afterEach(async () => {
    await rm(directory, { recursive: true, force: true });
  });

  async function createLambda(config: Record<string, unknown> = {}) {
    const zipFile = new fs.File("zip", { config: { filePath } });
    zipFile.setOutput({
      filePath,
      sourceSha256: "source",
      fileSha256: await sha256Base64(filePath),
    });
    const role = new LambdaIamRole("role");
    role.setOutput({ Arn: "arn:aws:iam::123456789012:role/app" } as any);
    return new LambdaFunction("app", {
      config: { Runtime: "nodejs22.x", Handler: "index.handler", ...config },
      dependencies: { role, zipFile },
    });
  }

  function mockGetFunction(CodeSha256: string) {
    mockLambda({
      getFunction: () =>
        settled({
          PackageType: "Zip",
          Role: "arn:aws:iam::123456789012:role/app",
          CodeSha256,
        }),
    });
  }

  async function planUnchanged(
    lambda: LambdaFunctionInstance,
    stored: Record<string, unknown> = {},
  ) {
    const params = {
      ...(await lambda.getParams()),
      FunctionName: "app",
      ...stored,
    };
    const plan = await createPlan({
      ...awsSession,
      app: "app",
      stage: "test",
      resources: [lambda],
      state: new MemoryStateBackend({
        "aws:lambda:app": {
          version: 1,
          id: "aws:lambda:app",
          type: LambdaFunction.type,
          provider: "test",
          config: lambda.config as DurableObject,
          params,
          output: params,
          lastOperation: "create",
          lastOperationAt: "2026-07-22T00:00:00.000Z",
        },
      }),
    });
    return plan.nodes[0];
  }

  it("shows the variable that drifted without either environment value", async () => {
    const lambda = await createLambda();
    lambda.contribute({
      Environment: {
        Variables: { TOKEN: "desired-token", OTHER: "same-value" },
      },
    });
    const CodeSha256 = await sha256Base64(filePath);
    mockLambda({
      getFunction: () =>
        settled({
          PackageType: "Zip",
          Role: "arn:aws:iam::123456789012:role/app",
          CodeSha256,
          Environment: {
            Variables: { TOKEN: "remote-token", OTHER: "same-value" },
          },
        }),
    });
    const node = await planUnchanged(lambda);
    const hidden = { $hidden: true };
    expect(node?.decision).toBe("drift-update");
    expect(node?.params?.Environment).toEqual({
      Variables: { TOKEN: hidden, OTHER: hidden },
    });
    expect(node?.diff?.updated.Environment).toEqual({
      Variables: { TOKEN: hidden },
    });
    expect(JSON.stringify(node)).not.toMatch(
      /desired-token|remote-token|same-value/,
    );
  });

  it("reports no drift when AWS reports the CodeSha256 of the archive", async () => {
    const lambda = await createLambda();
    mockGetFunction(await sha256Base64(filePath));

    expect(await planUnchanged(lambda)).toMatchObject({ decision: "noop" });
  });

  // Earlier versions recorded ReservedConcurrentExecutions: 1 on the function.
  it("ignores a ReservedConcurrentExecutions param in state", async () => {
    const lambda = await createLambda();
    mockGetFunction(await sha256Base64(filePath));

    expect(
      await planUnchanged(lambda, { ReservedConcurrentExecutions: 1 }),
    ).toMatchObject({ decision: "noop" });
  });

  it("reports drift when AWS reports a different CodeSha256", async () => {
    const lambda = await createLambda();
    mockGetFunction("other");

    expect(await planUnchanged(lambda)).toMatchObject({
      decision: "drift-update",
    });
  });

  it.each([
    ["Runtime", { Runtime: undefined }],
    ["Handler", { Handler: undefined }],
  ])("refuses a function without a %s", async (_, config) => {
    const lambda = await createLambda(config);

    await expect(lambda.getParams()).rejects.toThrow(
      "needs a Runtime and a Handler",
    );
  });

  it("refuses an ImageConfig, which Lambda takes only for an image", async () => {
    const lambda = await createLambda({ ImageConfig: { Command: ["app"] } });

    await expect(lambda.getParams()).rejects.toThrow("Remove ImageConfig");
  });

  it("uploads the archive without passing CodeFilePath to AWS", async () => {
    const lambda = await createLambda();
    const calls = mockLambda();

    await lambda.create(await lambda.getParams());

    expect(calls.map(({ method }) => method)).toEqual(["createFunction"]);
    const { input } = calls[0]!;
    expect(input).not.toHaveProperty("CodeFilePath");
    expect(Buffer.from(input.Code.ZipFile).toString()).toBe("zip bytes");
  });

  it("sends the contributed variables on create", async () => {
    const lambda = await createLambda();
    lambda.contribute({ Environment: { Variables: { ORDERS: "arn:orders" } } });
    const calls = mockLambda();

    await lambda.create(await lambda.getParams());

    expect(calls[0]!.input.Environment).toEqual({
      Variables: { ORDERS: "arn:orders" },
    });
  });

  it("reports a function that already exists as ResourceAlreadyExistsError", async () => {
    const lambda = await createLambda();
    mockLambda({
      createFunction: () => {
        throw lambdaError(
          AwsAlreadyExistsError,
          "CreateFunction",
          {
            code: "ResourceConflictException",
            message: "Function already exist: app",
            status: 409,
          },
          { kind: "already exists", code: "ResourceConflictException" },
        );
      },
    });

    await expect(lambda.create(await lambda.getParams())).rejects.toSatisfy(
      ResourceAlreadyExistsError.is,
    );
  });

  it("waits for IAM when Lambda can't assume a role created just before", async () => {
    const lambda = await createLambda();
    mockLambda({
      createFunction: () => {
        throw lambdaError(
          AwsInvalidInputError,
          "CreateFunction",
          {
            code: "InvalidParameterValueException",
            message:
              "The role defined for the function cannot be assumed by Lambda.",
          },
          { kind: "invalid input", code: "InvalidParameterValueException" },
        );
      },
    });

    await expect(lambda.create(await lambda.getParams())).rejects.toSatisfy(
      ResourceOperationPendingError.is,
    );
  });

  it("does not create the function when the archive changed after params were computed", async () => {
    const lambda = await createLambda();
    const params = await lambda.getParams();
    await writeFile(filePath, "changed bytes");
    const changedSha256 = await sha256Base64(filePath);
    const calls = mockLambda();

    await expect(lambda.create(params)).rejects.toThrow(
      `Lambda code at ${filePath} has SHA-256 ${changedSha256}, but this deploy expects ${params.CodeSha256}`,
    );
    expect(calls).toEqual([]);
  });

  const state = (lambda: LambdaFunctionInstance, params: any) =>
    lambda.toState({
      ...params,
      FunctionArn: "arn:aws:lambda:eu-west-2:123456789012:function:app",
      RevisionId: "rev-1",
      State: "Active",
    });

  it("updates the code with the configured architecture", async () => {
    const lambda = await createLambda();
    const params = { ...(await lambda.getParams()), FunctionName: "app" };
    const calls = mockLambda();

    await lambda.update!(
      { FunctionName: "app" },
      { Architectures: ["arm64"] } as any,
      { ...params, Architectures: ["arm64"] },
      state(lambda, params),
    );

    expect(calls.map(({ method }) => method)).toEqual(["updateFunctionCode"]);
    expect(calls[0]!.input).toMatchObject({
      FunctionName: "app",
      Architectures: ["arm64"],
    });
    expect(Buffer.from(calls[0]!.input.ZipFile).toString()).toBe("zip bytes");
  });

  it("updates the code after the configuration, and skips the configuration on the attempt after a conflict", async () => {
    const lambda = await createLambda();
    const params = { ...(await lambda.getParams()), FunctionName: "app" };
    const patch = { Timeout: 30, CodeSha256: params.CodeSha256 } as any;
    const conflict = lambdaError(
      AwsUnavailableError,
      "UpdateFunctionCode",
      {
        code: "ResourceConflictException",
        message:
          "The operation cannot be performed at this time. An update is in progress for resource: arn",
        status: 409,
      },
      { kind: "retry", code: "ResourceConflictException" },
    );
    let calls = mockLambda({
      updateFunctionCode: () => {
        throw conflict;
      },
    });

    const pending = await lambda.update!(
      { FunctionName: "app" },
      patch,
      params,
      state(lambda, params),
    ).catch((error: unknown) => error);

    expect(calls.map(({ method }) => method)).toEqual([
      "updateFunctionConfiguration",
      "updateFunctionCode",
    ]);
    expect(pending).toSatisfy(ResourceOperationPendingError.is);
    const { callbackContext } = pending as ResourceOperationPendingError;

    vi.restoreAllMocks();
    calls = mockLambda();
    await lambda.update!(
      { FunctionName: "app" },
      patch,
      params,
      state(lambda, params),
      callbackContext,
    );

    expect(calls.map(({ method }) => method)).toEqual(["updateFunctionCode"]);
  });

  it("makes the function's tags equal to the configured tags", async () => {
    const lambda = await createLambda();
    const params = { ...(await lambda.getParams()), FunctionName: "app" };
    const calls = mockLambda({
      getFunction: () => ({
        ...settled(),
        Tags: JSON.parse('{"team":"a","old":"x","__proto__":"y"}'),
      }),
    });

    await lambda.update!(
      { FunctionName: "app" },
      { Tags: { team: "b" } } as any,
      { ...params, Tags: { team: "b" } },
      state(lambda, params),
    );

    const Resource = "arn:aws:lambda:eu-west-2:123456789012:function:app";
    expect(calls.filter(({ method }) => method !== "getFunction")).toEqual([
      {
        method: "untagResource",
        input: { Resource, TagKeys: ["old", "__proto__"] },
      },
      { method: "tagResource", input: { Resource, Tags: { team: "b" } } },
    ]);
  });

  it("removes the code signing configuration that config removed", async () => {
    const lambda = await createLambda();
    const params = { ...(await lambda.getParams()), FunctionName: "app" };
    const calls = mockLambda();

    await lambda.update!(
      { FunctionName: "app" },
      { CodeSigningConfigArn: undefined } as any,
      params,
      state(lambda, params),
    );

    expect(calls).toEqual([
      {
        method: "deleteFunctionCodeSigningConfig",
        input: { FunctionName: "app" },
      },
    ]);
  });

  it("deletes a function that is already gone without an error", async () => {
    const lambda = await createLambda();
    mockLambda({
      deleteFunction: () => {
        throw lambdaError(
          AwsInvalidInputError,
          "DeleteFunction",
          {
            code: "ResourceNotFoundException",
            message: "Function not found",
            status: 404,
          },
          { kind: "not found", code: "ResourceNotFoundException" },
        );
      },
    });

    await expect(
      lambda.delete({ FunctionName: "app" }, {} as any),
    ).resolves.toBeUndefined();
  });

  it("does not update the code when the archive changed after params were computed", async () => {
    const lambda = await createLambda();
    const params = await lambda.getParams();
    await writeFile(filePath, "changed bytes");
    const calls = mockLambda();

    await expect(
      lambda.update!(
        { FunctionName: "app" },
        { CodeSha256: params.CodeSha256 } as typeof params,
        params,
        lambda.toState({
          ...params,
          FunctionArn: "arn:aws:lambda:eu-west-2:123456789012:function:app",
          RevisionId: "rev-1",
          State: "Active",
        }),
      ),
    ).rejects.toThrow("start a new deploy");
    expect(calls).toEqual([]);
  });
});

async function sha256Base64(filePath: string) {
  const bytes = await readFile(filePath);
  return crypto.createHash("sha256").update(bytes).digest("base64");
}

describe("Lambda settings that config leaves out", () => {
  const lambda = new LambdaFunction("app", {
    config: {} as any,
    dependencies: {} as any,
  });

  async function sent(patch: Record<string, unknown>) {
    const calls = mockLambda();
    await lambda.update!(
      { FunctionName: "app" },
      patch as any,
      {} as any,
      {} as any,
    );
    expect(calls.map(({ method }) => method)).toEqual([
      "updateFunctionConfiguration",
    ]);
    return calls[0]!.input;
  }

  it.each([
    ["Description", ""],
    ["Timeout", 3],
    ["MemorySize", 128],
    ["VpcConfig", { SubnetIds: [], SecurityGroupIds: [] }],
    ["Environment", { Variables: {} }],
    ["DeadLetterConfig", { TargetArn: "" }],
    ["KMSKeyArn", ""],
    ["TracingConfig", { Mode: "PassThrough" }],
    ["Layers", []],
    ["FileSystemConfigs", []],
    ["EphemeralStorage", { Size: 512 }],
    ["SnapStart", { ApplyOn: "None" }],
    ["LoggingConfig", { LogFormat: "Text" }],
  ])("clears %s when it is removed from config", async (field, cleared) => {
    expect(await sent({ [field]: undefined })).toEqual({
      FunctionName: "app",
      [field]: cleared,
    });
  });

  it("removes the file system and the VPC in one request", async () => {
    expect(
      await sent({ FileSystemConfigs: undefined, VpcConfig: undefined }),
    ).toEqual({
      FunctionName: "app",
      FileSystemConfigs: [],
      VpcConfig: { SubnetIds: [], SecurityGroupIds: [] },
    });
  });

  it.each([
    ["TracingConfig", { Mode: "PassThrough" }],
    ["SnapStart", { ApplyOn: "None" }],
    ["DeadLetterConfig", { TargetArn: "" }],
  ])("clears %s when config sets it to {}", async (field, cleared) => {
    expect((await sent({ [field]: {} }))[field]).toEqual(cleared);
  });

  it("sends the members that config sets", async () => {
    expect(
      await sent({
        TracingConfig: { Mode: "Active" },
        LoggingConfig: { LogFormat: "JSON", LogGroup: "/orders" },
      }),
    ).toEqual({
      FunctionName: "app",
      TracingConfig: { Mode: "Active" },
      LoggingConfig: { LogFormat: "JSON", LogGroup: "/orders" },
    });
  });

  async function drift(
    params: Record<string, unknown>,
    remote: Record<string, unknown>,
  ) {
    mockLambda({ getFunction: () => settled(remote) });
    const output = await lambda.read!(
      { FunctionName: "app" },
      {},
      params as any,
    );
    return decideDriftAction({
      resource: lambda,
      params,
      driftRead: { kind: "present", output: output as any, invalidFields: [] },
    }).decision;
  }

  const text = { LogFormat: "Text", LogGroup: "/aws/lambda/app" };
  const json = {
    LogFormat: "JSON",
    ApplicationLogLevel: "INFO",
    SystemLogLevel: "INFO",
    LogGroup: "/aws/lambda/app",
  };

  it.each([
    [{ TracingConfig: {} }, { TracingConfig: { Mode: "PassThrough" } }],
    [{ SnapStart: {} }, {}],
    [{ LoggingConfig: {} }, { LoggingConfig: text }],
    [{ LoggingConfig: { LogFormat: "JSON" } }, { LoggingConfig: json }],
    [
      { LoggingConfig: { LogGroup: "/orders" } },
      { LoggingConfig: { ...text, LogGroup: "/orders" } },
    ],
  ])("plans no change for %j when AWS has the defaults", async (a, b) => {
    expect(await drift(a, b)).toBe("noop");
  });

  it.each([
    [{ TracingConfig: {} }, { TracingConfig: { Mode: "Active" } }],
    [
      { LoggingConfig: { LogGroup: "/aws/lambda/app" } },
      { LoggingConfig: json },
    ],
    [
      { LoggingConfig: { LogFormat: "JSON" } },
      { LoggingConfig: { ...json, SystemLogLevel: "WARN" } },
    ],
  ])("plans an update of %j when AWS has another value", async (a, b) => {
    expect(await drift(a, b)).toBe("drift-update");
  });
});

describe("Lambda environment", () => {
  function createLambda(Environment?: LambdaEnvironment) {
    const lambda = new LambdaFunction("app", {
      config: { Environment },
      dependencies: {} as any,
    });
    lambda.deriveParams = async () => ({});
    return lambda;
  }

  it("merges contributions to the environment key by key", async () => {
    const lambda = createLambda({ Variables: { STAGE: "prod" } });
    lambda.contribute({ Environment: { Variables: { ORDERS: "arn:orders" } } });
    lambda.contribute({
      Environment: { Variables: { REFUNDS: "arn:refunds" } },
    });

    expect((await lambda.getParams()).Environment).toEqual({
      Variables: {
        STAGE: "prod",
        ORDERS: "arn:orders",
        REFUNDS: "arn:refunds",
      },
    });
  });

  it("names both contributors when they set one key to different values", async () => {
    const lambda = createLambda();
    lambda.contribute({ Environment: { Variables: { ORDERS: "arn:a" } } });
    lambda.contribute({ Environment: { Variables: { ORDERS: "arn:b" } } });

    const params = lambda.getParams();
    await expect(params).rejects.not.toThrow(/arn:a|arn:b/);
    await expect(params).rejects.toThrow(
      /lambda\.test\.ts:\d+ and .*lambda\.test\.ts:\d+ both set Environment\.Variables\.ORDERS/,
    );
  });

  it("sends the variables on update", async () => {
    const calls = mockLambda();

    await createLambda().update!(
      { FunctionName: "app" },
      { Environment: { Variables: { STAGE: "prod" } } } as any,
      { FunctionName: "app" } as any,
      {} as any,
    );

    expect(calls[0]!.input.Environment).toEqual({
      Variables: { STAGE: "prod" },
    });
  });

  function mockRead(Variables: Record<string, string>) {
    mockLambda({ getFunction: () => settled({ Environment: { Variables } }) });
  }

  it("withholds values when the read has no declaration", async () => {
    mockRead({ STAGE: "prod" });

    const result: any = await createLambda().read!(
      { FunctionName: "app" },
      {} as any,
    );

    expect(result.Environment).toEqual({
      Variables: { STAGE: "[undeclared]" },
    });
  });

  it("keeps only markers for credentials present in a read", async () => {
    const token = credentialMarker("source", "value", "v1");
    mockRead({ TITLE: "tea", TOKEN: "private", OLD_TOKEN: "old-private" });
    const result = await createLambda().read!({ FunctionName: "app" }, {}, {
      Environment: { Variables: { TITLE: "tea", TOKEN: token, LOST: token } },
    } as any);

    expect(result).toHaveProperty("Environment", {
      Variables: { TITLE: "tea", TOKEN: token, OLD_TOKEN: "[undeclared]" },
    });
  });

  it("keeps an unchanged credential when replacing the environment", async () => {
    const calls = mockLambda({
      getFunction: () =>
        settled({
          Environment: { Variables: { TOKEN: "kept", OLD: "removed" } },
        }),
    });
    await createLambda().update!(
      { FunctionName: "app" },
      { Environment: { Variables: { TOKEN: undefined, TITLE: "tea" } } } as any,
      {} as any,
      {} as any,
    );
    expect(calls[1]!.input.Environment).toEqual({
      Variables: { TITLE: "tea", TOKEN: "kept" },
    });
  });

  async function driftDecision(lambda: LambdaFunctionInstance) {
    const params = await lambda.getParams();
    const output = await lambda.read!({ FunctionName: "app" }, {}, params);
    return decideDriftAction({
      resource: lambda,
      params,
      driftRead: { kind: "present", output: output as any, invalidFields: [] },
    }).decision;
  }

  it("reports no drift when the function holds the contributed variables", async () => {
    const lambda = createLambda();
    lambda.contribute({ Environment: { Variables: { ORDERS: "arn:orders" } } });
    mockRead({ ORDERS: "arn:orders" });

    expect(await driftDecision(lambda)).toBe("noop");
  });

  it("reports drift when a variable has a different value in AWS", async () => {
    const lambda = createLambda();
    lambda.contribute({ Environment: { Variables: { ORDERS: "arn:orders" } } });
    mockRead({ ORDERS: "arn:other" });

    expect(await driftDecision(lambda)).toBe("drift-update");
  });

  it("rejects variables over Lambda's 4 KB limit", async () => {
    const calls = mockLambda();
    const Variables: Record<string, string> = {};
    for (let i = 0; i < 100; i++) {
      Variables[`QUEUE_${i}`] = `arn:aws:sqs:eu-west-2:123456789012:queue-${i}`;
    }

    await expect(
      createLambda().update!(
        { FunctionName: "app" },
        { Environment: { Variables } } as any,
        { FunctionName: "app" } as any,
        {} as any,
      ),
    ).rejects.toThrow(
      /Lambda function app: the environment variables are \d+ bytes, over Lambda's limit of 4096 bytes\. Bind fewer or shorter values in the declaration's env\./,
    );
    expect(calls).toEqual([]);
  });

  it("clears the variables when an update sets an empty environment", async () => {
    const calls = mockLambda();

    await createLambda().update!(
      { FunctionName: "app" },
      { Environment: {} } as any,
      { FunctionName: "app" } as any,
      {} as any,
    );

    expect(calls[0]!.input.Environment).toEqual({ Variables: {} });
  });
});
