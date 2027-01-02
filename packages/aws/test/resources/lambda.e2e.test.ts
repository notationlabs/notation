import crypto from "node:crypto";
import {
  globSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { crc32 } from "node:zlib";
import * as iam from "@aws-sdk/client-iam";
import * as lambda from "@aws-sdk/client-lambda";
import { matchError } from "@notation/blueprints-core";
import { decideDriftAction } from "@notation/reconciler";
import {
  ResourceNotFoundError,
  ResourceOperationPendingError,
  type ResourceOperationContext,
} from "@notation/resource";
import { afterAll, afterEach, beforeAll, expect, it, vi } from "vitest";
import { LambdaFunction } from "src/resources/lambda/lambda";
import { LambdaPermission } from "src/resources/lambda/lambda-permission";
import { LambdaEventSourceMapping } from "src/resources/lambda/lambda-event-source-mapping";
import {
  clients,
  describeE2e,
  functionsWithPrefix,
  region,
  runPrefix,
  useProject,
} from "../e2e";

// The first suite calls the resources' operations itself, without a project, so it
// makes and deletes only the role, function, queue and mapping that it names.
// It doesn't test LambdaFunctionConcurrency, as a reservation takes from the
// account's concurrency.

const functionName = `${runPrefix}-fn`;
const roleName = `${runPrefix}-fn-role`;
const queueName = `${runPrefix}-queue`;

/** Returns a zip archive that stores `index.js`, uncompressed. */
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
    if (matchError(error, clients.sqs.deleteQueue)?.kind === "not found") {
      return;
    }
    throw error;
  }
}

/** Polls until the event source mapping is gone, for up to two minutes. */
async function waitUntilMappingDeleted(UUID: string): Promise<void> {
  const deadline = Date.now() + 120_000;
  while (Date.now() < deadline) {
    try {
      await clients.lambda.send(
        new lambda.GetEventSourceMappingCommand({ UUID }),
      );
    } catch (error) {
      if (error instanceof lambda.ResourceNotFoundException) return;
      throw error;
    }
    await sleep(2_000);
  }
  throw new Error(
    `Event source mapping ${UUID} was still there after 2 minutes`,
  );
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

  // Each step runs on its own, so a failed step doesn't leave the resources
  // of the later steps behind. The errors are thrown together at the end,
  // each named by its step, so a failed cleanup shows its cause.
  afterAll(async () => {
    const failures: string[] = [];
    async function step(name: string, run: () => Promise<unknown>) {
      try {
        await run();
      } catch (error) {
        failures.push(`${name}: ${String(error)}`);
      }
    }

    if (mappingUuid) {
      const UUID = mappingUuid;
      // The test's own delete leaves the mapping Deleting, and a second delete
      // of a Deleting mapping is refused as in use, so that refusal is left to
      // the wait below.
      await step("delete the event source mapping", async () => {
        try {
          await ignoreNotFound(
            clients.lambda.send(
              new lambda.DeleteEventSourceMappingCommand({ UUID }),
            ),
          );
        } catch (error) {
          if (!(error instanceof lambda.ResourceInUseException)) throw error;
        }
      });
      // A mapping is deleted asynchronously; the queue and the role it uses
      // are deleted once it is gone.
      await step("wait for the event source mapping to be deleted", () =>
        waitUntilMappingDeleted(UUID),
      );
    }
    await step("delete the function", () =>
      ignoreNotFound(
        clients.lambda.send(
          new lambda.DeleteFunctionCommand({ FunctionName: functionName }),
        ),
      ),
    );
    if (queueUrl) {
      const QueueUrl = queueUrl;
      await step("delete the queue", () =>
        ignoreNotFound(clients.sqs.deleteQueue({ QueueUrl })),
      );
    }
    await step('delete the role\'s inline policy "queue"', () =>
      ignoreNotFound(
        clients.iam.send(
          new iam.DeleteRolePolicyCommand({
            RoleName: roleName,
            PolicyName: "queue",
          }),
        ),
      ),
    );
    await step("delete the role", () =>
      ignoreNotFound(
        clients.iam.send(new iam.DeleteRoleCommand({ RoleName: roleName })),
      ),
    );
    rmSync(directory, { recursive: true, force: true });

    if (failures.length > 0) {
      throw new Error(`Cleanup failed:\n${failures.join("\n")}`);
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

  /** Updates the function to `next`, and returns the next deploy's decision. */
  async function deployTwice(patch: object, next: typeof params) {
    await settle((context) =>
      fn.update!(key, patch as any, next, {} as any, context),
    );
    const output = await settle(() => fn.read!(key, {}, next));
    const { decision } = decideDriftAction({
      resource: fn,
      params: next,
      driftRead: { kind: "present", output: output as any, invalidFields: [] },
    });
    return { output, decision };
  }

  it("returns the settings that config removes to Lambda's defaults", async () => {
    const settings = {
      Description: "notation-e2e",
      Timeout: 20,
      MemorySize: 256,
      Environment: { Variables: { STAGE: "e2e" } },
      EphemeralStorage: { Size: 1_024 },
      TracingConfig: { Mode: "Active" as const },
      LoggingConfig: {
        LogFormat: "JSON" as const,
        SystemLogLevel: "WARN" as const,
      },
    };
    const set = await deployTwice(settings, { ...params, ...settings });
    expect(set.output).toMatchObject(settings);
    expect(set.decision).toBe("noop");

    const { Timeout: _, ...rest } = params;
    const removed = Object.fromEntries(
      Object.keys(settings).map((name) => [name, undefined]),
    );
    const cleared = await deployTwice(removed, rest);
    expect(cleared.output).toMatchObject({
      Description: "",
      Timeout: 3,
      MemorySize: 128,
      EphemeralStorage: { Size: 512 },
      TracingConfig: { Mode: "PassThrough" },
      LoggingConfig: {
        LogFormat: "Text",
        LogGroup: `/aws/lambda/${functionName}`,
      },
    });
    expect(cleared.output).toHaveProperty("Environment", undefined);
    expect(cleared.decision).toBe("noop");
    params = rest;
  });

  it("changes nothing on a second deploy of settings that leave members out", async () => {
    const active = { TracingConfig: { Mode: "Active" as const } };
    await deployTwice(active, { ...params, ...active });

    const partial = {
      TracingConfig: {},
      SnapStart: {},
      LoggingConfig: { LogFormat: "JSON" as const },
    };
    params = { ...params, ...partial };
    const { output, decision } = await deployTwice(partial, params);

    expect(output).toMatchObject(partial);
    expect(output).toHaveProperty("TracingConfig", {});
    expect(decision).toBe("noop");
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
      // A rule that doesn't exist, so the permission lets no caller invoke the
      // function.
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
    ({ QueueUrl: queueUrl } = await clients.sqs.createQueue({
      QueueName: queueName,
    }));
    const { Attributes } = await clients.sqs.getQueueAttributes({
      QueueUrl: queueUrl,
      AttributeNames: ["QueueArn"],
    });
    queueArn = Attributes.QueueArn;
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

describeE2e("The environment variables of a LambdaFunction", () => {
  const project = useProject();
  afterEach(() => void vi.unstubAllEnvs());

  /** What the CLI wrote to disk for the deployment: state and journal. */
  const stateFiles = () =>
    globSync(path.join(project.root, ".notation/**/*"))
      .filter((file) => statSync(file).isFile())
      .map((file) => readFileSync(file, "latin1"))
      .join("\n");

  it("reach Lambda, and never the state, a plan or the output", async () => {
    project.write(
      "runtime/greeter.ts",
      `
      import { $lambda, type LambdaHandler } from "@notation/aws/lambda";

      export const lambda = $lambda({
        id: "greeter",
        env: () => ({ TOKEN: process.env.E2E_TOKEN ?? "", STAGE: "e2e" }),
      });

      export const handler: LambdaHandler<typeof lambda> = async () => {};
      `,
    );
    project.write(
      "infra/main.ts",
      `import { lambda } from "../runtime/greeter";\nvoid lambda.id;`,
    );
    const secrets: string[] = [];
    const secret = () => {
      const value = crypto.randomBytes(12).toString("hex");
      secrets.push(value);
      return value;
    };
    const change = () => {
      const value = secret();
      vi.stubEnv("E2E_TOKEN", value);
      return value;
    };
    const printed: string[] = [];
    const run = async (command: "plan" | "deploy" | "destroy") => {
      const output = await project.notation(command);
      printed.push(output);
      return output;
    };
    const live = async () => {
      const names = await functionsWithPrefix(project.scope);
      expect(names).toHaveLength(1);
      const { Environment, RevisionId } = await clients.lambda.send(
        new lambda.GetFunctionConfigurationCommand({ FunctionName: names[0] }),
      );
      return {
        FunctionName: names[0]!,
        RevisionId,
        Variables: Environment?.Variables,
      };
    };

    const first = change();
    await run("plan");
    await run("deploy");
    const created = await live();
    expect(created.Variables).toEqual({ TOKEN: first, STAGE: "e2e" });

    // Each command is a new process, which has only the hashes to compare.
    await run("deploy");
    expect((await live()).RevisionId).toBe(created.RevisionId);

    const second = change();
    expect(await run("plan")).toContain("Environment.Variables.TOKEN");
    await run("deploy");
    expect((await live()).Variables).toEqual({ TOKEN: second, STAGE: "e2e" });

    await clients.lambda.send(
      new lambda.UpdateFunctionConfigurationCommand({
        FunctionName: created.FunctionName,
        Environment: { Variables: { TOKEN: secret(), STAGE: "e2e" } },
      }),
    );
    expect(await run("plan")).toContain("Environment.Variables.TOKEN");
    await run("deploy");
    expect((await live()).Variables).toEqual({ TOKEN: second, STAGE: "e2e" });

    const state = stateFiles();
    // The search finds what the state does hold.
    expect(state).toContain("TOKEN");
    expect(state).toContain(created.FunctionName);
    await run("destroy");
    expect(await functionsWithPrefix(project.scope)).toEqual([]);
    const everything = [state, stateFiles(), ...printed].join("\n");
    for (const value of secrets) {
      for (const encoding of ["utf8", "base64"] as const) {
        const text = Buffer.from(value).toString(encoding);
        expect(everything.includes(text)).toBe(false);
      }
    }
  });
});
