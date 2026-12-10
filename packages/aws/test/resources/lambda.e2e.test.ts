import crypto from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { crc32 } from "node:zlib";
import * as iam from "@aws-sdk/client-iam";
import * as lambda from "@aws-sdk/client-lambda";
import * as sqs from "@aws-sdk/client-sqs";
import {
  ResourceNotFoundError,
  ResourceOperationPendingError,
  type ResourceOperationContext,
} from "@notation/resource";
import { afterAll, beforeAll, expect, it } from "vitest";
import { LambdaFunction } from "src/resources/lambda/lambda";
import { LambdaPermission } from "src/resources/lambda/lambda-permission";
import { LambdaEventSourceMapping } from "src/resources/lambda/lambda-event-source-mapping";
import { clients, describeE2e, region, runPrefix } from "../e2e";

// This test calls the resources' operations itself, without a project, so it
// makes and deletes only the role, function, queue and mapping that it names.
// It doesn't test LambdaFunctionConcurrency, as a reservation takes from the
// account's concurrency.

const functionName = `${runPrefix}-fn`;
const roleName = `${runPrefix}-fn-role`;
const queueName = `${runPrefix}-queue`;

/** A zip archive that stores `index.js`, uncompressed. */
function zipOf(source: string): Buffer {
  const name = Buffer.from("index.js");
  const data = Buffer.from(source);
  const crc = crc32(data);
  const local = Buffer.alloc(30);
  local.writeUInt32LE(0x04034b50, 0);
  local.writeUInt16LE(20, 4);
  local.writeUInt32LE(crc, 14);
  local.writeUInt32LE(data.length, 18);
  local.writeUInt32LE(data.length, 22);
  local.writeUInt16LE(name.length, 26);
  const central = Buffer.alloc(46);
  central.writeUInt32LE(0x02014b50, 0);
  central.writeUInt16LE(20, 4);
  central.writeUInt16LE(20, 6);
  central.writeUInt32LE(crc, 16);
  central.writeUInt32LE(data.length, 20);
  central.writeUInt32LE(data.length, 24);
  central.writeUInt16LE(name.length, 28);
  const centralOffset = local.length + name.length + data.length;
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(1, 8);
  end.writeUInt16LE(1, 10);
  end.writeUInt32LE(central.length + name.length, 12);
  end.writeUInt32LE(centralOffset, 16);
  return Buffer.concat([local, name, data, central, name, end]);
}

/** Calls `operation` until it doesn't end pending, as the reconciler does. */
async function settle<T>(
  operation: (context?: ResourceOperationContext) => Promise<T>,
): Promise<T> {
  let context: ResourceOperationContext | undefined;
  for (let attempt = 0; attempt < 120; attempt++) {
    try {
      return await operation(context);
    } catch (error) {
      if (!ResourceOperationPendingError.is(error)) throw error;
      context = error.callbackContext;
      await sleep(error.retryAfterMs);
    }
  }
  throw new Error("The operation stayed pending");
}

async function ignoreNotFound(call: Promise<unknown>): Promise<void> {
  try {
    await call;
  } catch (error) {
    if (error instanceof lambda.ResourceNotFoundException) return;
    if (error instanceof iam.NoSuchEntityException) return;
    if (error instanceof sqs.QueueDoesNotExist) return;
    throw error;
  }
}

describeE2e("Lambda resources", () => {
  let directory: string;
  let roleArn: string;
  let queueUrl: string | undefined;
  let queueArn: string;
  let mappingUuid: string | undefined;

  const fn = new LambdaFunction("e2e-fn", {
    config: {} as any,
    dependencies: {} as any,
  });

  function writeCode(message: string) {
    const zip = zipOf(
      `exports.handler = async () => ${JSON.stringify(message)};`,
    );
    const CodeFilePath = path.join(directory, `${message}.zip`);
    writeFileSync(CodeFilePath, zip);
    const CodeSha256 = crypto.createHash("sha256").update(zip).digest("base64");
    return { CodeFilePath, CodeSha256 };
  }

  async function invoke(): Promise<unknown> {
    const result = await clients.lambda.send(
      new lambda.InvokeCommand({ FunctionName: functionName }),
    );
    return JSON.parse(new TextDecoder().decode(result.Payload));
  }

  beforeAll(async () => {
    directory = mkdtempSync(path.join(tmpdir(), `${runPrefix}-`));
    const { Role } = await clients.iam.send(
      new iam.CreateRoleCommand({
        RoleName: roleName,
        AssumeRolePolicyDocument: JSON.stringify({
          Version: "2012-10-17",
          Statement: [
            {
              Effect: "Allow",
              Principal: { Service: "lambda.amazonaws.com" },
              Action: "sts:AssumeRole",
            },
          ],
        }),
      }),
    );
    roleArn = Role!.Arn!;
  });

  afterAll(async () => {
    try {
      if (mappingUuid) {
        await ignoreNotFound(
          clients.lambda.send(
            new lambda.DeleteEventSourceMappingCommand({ UUID: mappingUuid }),
          ),
        );
      }
      await ignoreNotFound(
        clients.lambda.send(
          new lambda.DeleteFunctionCommand({ FunctionName: functionName }),
        ),
      );
      if (queueUrl) {
        await ignoreNotFound(
          clients.sqs.send(new sqs.DeleteQueueCommand({ QueueUrl: queueUrl })),
        );
      }
      await ignoreNotFound(
        clients.iam.send(
          new iam.DeleteRolePolicyCommand({
            RoleName: roleName,
            PolicyName: "queue",
          }),
        ),
      );
      await ignoreNotFound(
        clients.iam.send(new iam.DeleteRoleCommand({ RoleName: roleName })),
      );
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });

  const key = { FunctionName: functionName };
  let params: Parameters<typeof fn.create>[0];

  it("creates a function, waiting for IAM to propagate its new role", async () => {
    params = {
      FunctionName: functionName,
      Role: roleArn,
      PackageType: "Zip",
      Runtime: "nodejs22.x",
      Handler: "index.handler",
      Timeout: 3,
      Tags: { suite: "notation-e2e" },
      ...writeCode("one"),
    };
    await settle(() => fn.create(params));
    const read = await settle(() => fn.read!(key));

    expect(read).toMatchObject({
      FunctionName: functionName,
      State: "Active",
      Timeout: 3,
      CodeSha256: params.CodeSha256,
      Tags: { suite: "notation-e2e" },
    });
    expect(await invoke()).toBe("one");
  });

  it("updates the configuration, the tags and the code", async () => {
    const next = {
      ...params,
      Timeout: 10,
      Tags: { owner: "notation-e2e" },
      ...writeCode("two"),
    };
    const patch = {
      Timeout: next.Timeout,
      Tags: next.Tags,
      CodeSha256: next.CodeSha256,
      CodeFilePath: next.CodeFilePath,
    };
    await settle((context) =>
      fn.update!(key, patch as any, next, {} as any, context),
    );
    const read = await settle(() => fn.read!(key));

    expect(read).toMatchObject({
      Timeout: 10,
      CodeSha256: next.CodeSha256,
      Tags: { owner: "notation-e2e" },
    });
    expect(await invoke()).toBe("two");
    params = next;
  });

  it("adds a permission to the function's policy, reads it and removes it", async () => {
    const permission = new LambdaPermission("e2e-permission", {
      config: {} as any,
      dependencies: {} as any,
    });
    const account = roleArn.split(":")[4];
    const permissionParams = {
      FunctionName: functionName,
      StatementId: `${runPrefix}-statement`,
      Action: "lambda:InvokeFunction",
      Principal: "events.amazonaws.com",
      // A rule that doesn't exist, so nothing can invoke the function.
      SourceArn: `arn:aws:events:${region}:${account}:rule/${runPrefix}-rule`,
    };
    const permissionKey = {
      FunctionName: functionName,
      StatementId: permissionParams.StatementId,
    };

    await settle(() => permission.create(permissionParams));
    expect(await permission.read!(permissionKey)).toEqual(permissionParams);

    await permission.delete(permissionKey, {} as any);
    await expect(permission.read!(permissionKey)).rejects.toSatisfy(
      ResourceNotFoundError.is,
    );
    await expect(
      permission.delete(permissionKey, {} as any),
    ).resolves.toBeUndefined();
  });

  it("maps a queue to the function, finds, updates and deletes the mapping", async () => {
    ({ QueueUrl: queueUrl } = await clients.sqs.send(
      new sqs.CreateQueueCommand({ QueueName: queueName }),
    ));
    const { Attributes } = await clients.sqs.send(
      new sqs.GetQueueAttributesCommand({
        QueueUrl: queueUrl,
        AttributeNames: ["QueueArn"],
      }),
    );
    queueArn = Attributes!.QueueArn!;
    await clients.iam.send(
      new iam.PutRolePolicyCommand({
        RoleName: roleName,
        PolicyName: "queue",
        PolicyDocument: JSON.stringify({
          Version: "2012-10-17",
          Statement: [
            {
              Effect: "Allow",
              Action: [
                "sqs:ReceiveMessage",
                "sqs:DeleteMessage",
                "sqs:GetQueueAttributes",
              ],
              Resource: queueArn,
            },
          ],
        }),
      }),
    );
    const mapping = new LambdaEventSourceMapping("e2e-mapping", {
      config: { EventSourceArn: queueArn, FunctionName: functionName },
    });
    const mappingParams = {
      EventSourceArn: queueArn,
      FunctionName: functionName,
      BatchSize: 10,
    };

    // The create waits while IAM applies the new policy.
    ({ UUID: mappingUuid } = await settle(() => mapping.create(mappingParams)));
    const mappingKey = { UUID: mappingUuid! };
    expect(await settle(() => mapping.read!(mappingKey))).toMatchObject({
      EventSourceArn: queueArn,
      BatchSize: 10,
      Enabled: true,
    });
    await expect(mapping.find!(mappingParams)).resolves.toEqual(mappingKey);

    await settle(() =>
      mapping.update!(
        mappingKey,
        { BatchSize: 5 } as any,
        { ...mappingParams, BatchSize: 5 },
        {} as any,
      ),
    );
    expect(await settle(() => mapping.read!(mappingKey))).toMatchObject({
      BatchSize: 5,
    });

    await settle(() => mapping.delete(mappingKey, {} as any));
    await expect(mapping.find!(mappingParams)).rejects.toSatisfy(
      ResourceNotFoundError.is,
    );
  });

  it("deletes the function, and deletes it again without an error", async () => {
    await fn.delete(key, {} as any);

    await expect(fn.read!(key)).rejects.toSatisfy(ResourceNotFoundError.is);
    await expect(fn.delete(key, {} as any)).resolves.toBeUndefined();
  });
});
