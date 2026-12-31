import crypto from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AwsInvalidInputError } from "@notation/blueprints-aws-lambda";
import { ResourceNotFoundError, type DurableObject } from "@notation/resource";
import { createPlan } from "@notation/reconciler";
import { MemoryStateBackend, type StateNode } from "@notation/state";
import { fs } from "@notation/std/resources";
import { LambdaFunctionConcurrency } from "src/resources/lambda/lambda-function-concurrency";
import { LambdaFunction } from "src/resources/lambda/lambda";
import { LambdaIamRole } from "src/resources/lambda/lambda-role";
import { lambdaError, mockLambda } from "./utils/lambda-client";
import { awsSession } from "../aws-session";

const fn = {
  output: { FunctionName: "app--prod--orders" },
  schema: {},
  outputRef() {},
} as any;
const key = { FunctionName: "app--prod--orders" };

const concurrency = (ReservedConcurrentExecutions = 10) =>
  new LambdaFunctionConcurrency("lambda:orders:concurrency", {
    config: { ReservedConcurrentExecutions },
    dependencies: { lambda: fn },
  });

afterEach(() => {
  vi.restoreAllMocks();
});

describe("LambdaFunctionConcurrency", () => {
  it("takes the function name from the lambda", async () => {
    expect(await concurrency().getParams()).toEqual({
      FunctionName: "app--prod--orders",
      ReservedConcurrentExecutions: 10,
    });
  });

  it("rejects a reserved concurrency that is not a whole number of 0 or more", () => {
    expect(() => concurrency(1.5)).toThrow(/ReservedConcurrentExecutions/);
    expect(() => concurrency(-1)).toThrow(/ReservedConcurrentExecutions/);
  });

  it("puts the reserved concurrency on create and update", async () => {
    const calls = mockLambda();
    const resource = concurrency();
    const params = await resource.getParams();

    await resource.create(params);
    await resource.update!(key, params, params, {} as any);

    const input = {
      FunctionName: "app--prod--orders",
      ReservedConcurrentExecutions: 10,
    };
    expect(calls).toEqual([
      { method: "putFunctionConcurrency", input },
      { method: "putFunctionConcurrency", input },
    ]);
  });

  it("deletes the reserved concurrency", async () => {
    const calls = mockLambda();

    await concurrency().delete(key, {} as any);

    expect(calls).toEqual([
      { method: "deleteFunctionConcurrency", input: key },
    ]);
  });

  const functionNotFound = (call: string) =>
    lambdaError(
      AwsInvalidInputError,
      call,
      {
        code: "ResourceNotFoundException",
        message: "Function not found",
        status: 404,
      },
      { kind: "not found", code: "ResourceNotFoundException" },
    );

  it("deletes the reservation of a function that is gone without an error", async () => {
    mockLambda({
      deleteFunctionConcurrency: () => {
        throw functionNotFound("DeleteFunctionConcurrency");
      },
    });

    await expect(concurrency().delete(key, {} as any)).resolves.toBeUndefined();
  });

  it("reads a function that is gone as not found", async () => {
    mockLambda({
      getFunctionConcurrency: () => {
        throw functionNotFound("GetFunctionConcurrency");
      },
    });

    await expect(concurrency().read!(key, {} as any)).rejects.toSatisfy(
      ResourceNotFoundError.is,
    );
  });

  it("reads the reserved concurrency", async () => {
    mockLambda({
      getFunctionConcurrency: () => ({ ReservedConcurrentExecutions: 10 }),
    });

    expect(await concurrency().read!(key, {} as any)).toEqual({
      FunctionName: "app--prod--orders",
      ReservedConcurrentExecutions: 10,
    });
  });

  it("is not found when the function reserves nothing, so drift recreates it", async () => {
    mockLambda();
    const resource = concurrency();

    await expect(resource.read!(key, {} as any)).rejects.toBeInstanceOf(
      ResourceNotFoundError,
    );

    const params = await resource.getParams();
    const plan = await createPlan({
      ...awsSession,
      app: "app",
      stage: "test",
      resources: [resource],
      state: new MemoryStateBackend({
        [resource.id]: {
          version: 1,
          id: resource.id,
          type: LambdaFunctionConcurrency.type,
          provider: "test",
          config: resource.config as DurableObject,
          params,
          output: params,
          lastOperation: "create",
          lastOperationAt: "2026-11-11T00:00:00.000Z",
        },
      }),
    });
    expect(plan.nodes[0]).toMatchObject({ decision: "drift-recreate" });
  });

  it("is replaced when the function is replaced, so the function keeps its reservation", async () => {
    const directory = await mkdtemp(
      path.join(tmpdir(), "notation-concurrency-"),
    );
    try {
      const filePath = path.join(directory, "handler.zip");
      await writeFile(filePath, "zip bytes");
      const zipFile = new fs.File("zip", { config: { filePath } });
      zipFile.setOutput({
        filePath,
        sourceSha256: "source",
        fileSha256: crypto
          .createHash("sha256")
          .update("zip bytes")
          .digest("base64"),
      });
      const role = new LambdaIamRole("role");
      role.setOutput({ Arn: "arn:aws:iam::123456789012:role/orders" } as any);
      const lambda = new LambdaFunction("lambda:orders", {
        config: { Runtime: "nodejs22.x", Handler: "index.handler" },
        dependencies: { role, zipFile },
      });
      const resource = new LambdaFunctionConcurrency(
        "lambda:orders:concurrency",
        {
          config: { ReservedConcurrentExecutions: 10 },
          dependencies: { lambda },
        },
      );

      const lambdaParams = {
        ...(await lambda.getParams()),
        FunctionName: "app--prod--orders",
        PackageType: "Image",
      };
      const concurrencyParams = {
        FunctionName: "app--prod--orders",
        ReservedConcurrentExecutions: 10,
      };
      const record = (
        id: string,
        type: string,
        params: StateNode["params"],
        dependsOn: string[],
      ): StateNode => ({
        version: 1,
        id,
        type,
        provider: "test",
        config: {},
        params,
        output: params,
        dependsOn,
        lastOperation: "create",
        lastOperationAt: "2026-11-11T00:00:00.000Z",
      });

      const plan = await createPlan({
        ...awsSession,
        app: "app",
        stage: "test",
        resources: [lambda, resource],
        state: new MemoryStateBackend({
          "aws:lambda:orders": record(
            "aws:lambda:orders",
            LambdaFunction.type,
            lambdaParams,
            [],
          ),
          "aws:lambda:orders:concurrency": record(
            "aws:lambda:orders:concurrency",
            LambdaFunctionConcurrency.type,
            concurrencyParams,
            ["aws:lambda:orders"],
          ),
        }),
        driftDetection: false,
      });

      // The function is replaced create-first, under a new name, so the
      // reservation is replaced when deploy reaches it, as its key changes.
      expect(plan.nodes).toMatchObject([
        {
          id: "aws:lambda:orders",
          decision: "replace",
          replaceFields: [{ name: "PackageType" }],
          replaceOrder: "create-first",
        },
        {
          id: "aws:lambda:orders:concurrency",
          decision: "replace",
          replaceFields: [{ name: "FunctionName", known: false }],
          replaceOrder: "delete-first",
        },
      ]);
      expect(plan.nodes[1]).not.toHaveProperty("replacedDependency");
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });
});
