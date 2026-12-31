import { afterEach, describe, expect, it, vi } from "vitest";
import {
  AwsAlreadyExistsError,
  AwsCancelledError,
  AwsError,
  AwsNetworkError,
  AwsPermissionError,
  AwsPreconditionError,
  AwsUnavailableError,
  type ErrorEntry,
} from "@notation/blueprints-aws-cloudwatch-logs";
import {
  ResourceAlreadyExistsError,
  ResourceCreationUnknownError,
  ResourceNotFoundError,
  ResourceOperationPendingError,
} from "@notation/resource";
import { decideDriftAction } from "@notation/reconciler";
import { cloudWatchLogsClient } from "src/resources/utils/aws-clients";
import { LambdaLogGroup } from "src/resources/lambda/lambda-log-group";

const params = {
  logGroupName: "/aws/lambda/app",
  retentionInDays: 7,
} as const;

const logGroup = new LambdaLogGroup("log-group", {
  config: { retentionInDays: 7 },
});

const methods = [
  "createLogGroup",
  "describeLogGroups",
  "deleteLogGroup",
  "putRetentionPolicy",
  "deleteRetentionPolicy",
  "associateKmsKey",
  "disassociateKmsKey",
  "listTagsForResource",
  "tagResource",
  "untagResource",
] as const;

type Method = (typeof methods)[number];

/**
 * Replaces the methods of the CloudWatch Logs client. A method answers with
 * what its function in `answers` returns or throws, or with `{}`. Returns the
 * calls that were made, in order.
 */
function mockClient(
  answers: Partial<Record<Method, (input: any) => unknown>> = {},
) {
  const logs = cloudWatchLogsClient();
  const calls: { method: Method; input: unknown }[] = [];
  for (const method of methods) {
    vi.spyOn(logs as Record<Method, any>, method).mockImplementation(
      async (input: unknown) => {
        calls.push({ method, input });
        return answers[method] ? answers[method](input) : {};
      },
    );
  }
  return calls;
}

/**
 * Makes the error that the client's method for `call` throws for an answer
 * that matched `matched`, as the client would.
 */
function awsError(
  Class: typeof AwsError,
  call: string,
  details: { code: string; message: string; status?: number },
  matched?: ErrorEntry,
): AwsError {
  return new Class({
    service: "cloudwatch-logs",
    call,
    status: 400,
    ...details,
    matched,
  });
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("LambdaLogGroup update", () => {
  const key = { logGroupName: "/aws/lambda/app" };
  const arn = "arn:aws:logs:eu-west-1:123456789012:log-group:/aws/lambda/app";

  function recordChanges(currentTags: Record<string, string> = {}) {
    const calls = mockClient({
      describeLogGroups: () => ({
        logGroups: [{ logGroupName: key.logGroupName, arn: `${arn}:*` }],
      }),
      listTagsForResource: () => ({ tags: currentTags }),
    });
    return {
      get changes() {
        return calls.filter(
          ({ method }) =>
            method !== "describeLogGroups" && method !== "listTagsForResource",
        );
      },
    };
  }

  it("sets only the retention when only the retention changed", async () => {
    const recorded = recordChanges();

    await logGroup.update!(
      key,
      { retentionInDays: 14 } as any,
      {
        ...params,
        retentionInDays: 14,
        kmsKeyId: "arn:aws:kms:eu-west-1:123456789012:key/a",
        tags: { team: "a" },
      },
      {} as any,
    );

    expect(recorded.changes).toEqual([
      {
        method: "putRetentionPolicy",
        input: { logGroupName: "/aws/lambda/app", retentionInDays: 14 },
      },
    ]);
  });

  it("deletes the retention policy when the patch sets the retention to null", async () => {
    const recorded = recordChanges();

    await logGroup.update!(
      key,
      { retentionInDays: null } as any,
      { logGroupName: key.logGroupName },
      {} as any,
    );

    expect(recorded.changes).toEqual([
      {
        method: "deleteRetentionPolicy",
        input: { logGroupName: "/aws/lambda/app" },
      },
    ]);
  });

  it("associates a KMS key, and disassociates one that config removed", async () => {
    const recorded = recordChanges();
    const kmsKeyId = "arn:aws:kms:eu-west-1:123456789012:key/a";

    await logGroup.update!(
      key,
      { kmsKeyId } as any,
      { ...params, kmsKeyId },
      {} as any,
    );
    await logGroup.update!(
      key,
      { kmsKeyId: undefined } as any,
      params,
      {} as any,
    );

    expect(recorded.changes).toEqual([
      {
        method: "associateKmsKey",
        input: { logGroupName: "/aws/lambda/app", kmsKeyId },
      },
      {
        method: "disassociateKmsKey",
        input: { logGroupName: "/aws/lambda/app" },
      },
    ]);
  });

  it("makes the tags equal to the configured tags", async () => {
    const recorded = recordChanges(
      JSON.parse('{"team":"a","old":"x","__proto__":"y"}'),
    );
    const tags = { team: "b" };

    await logGroup.update!(
      key,
      { tags } as any,
      { ...params, tags },
      {} as any,
    );

    expect(recorded.changes).toEqual([
      {
        method: "untagResource",
        input: { resourceArn: arn, tagKeys: ["old", "__proto__"] },
      },
      { method: "tagResource", input: { resourceArn: arn, tags } },
    ]);
  });

  it("reports a throttled call as pending", async () => {
    mockClient({
      putRetentionPolicy: () => {
        throw awsError(
          AwsUnavailableError,
          "PutRetentionPolicy",
          { code: "ThrottlingException", message: "Rate exceeded" },
          { kind: "retry", code: "ThrottlingException" },
        );
      },
    });

    await expect(
      logGroup.update!(
        key,
        { retentionInDays: 14 } as any,
        { ...params, retentionInDays: 14 },
        {} as any,
      ),
    ).rejects.toSatisfy(ResourceOperationPendingError.is);
  });
});

describe("LambdaLogGroup drift", () => {
  /**
   * Reads a log group whose retention in AWS is `retentionInDays`, decides
   * the drift action for the params in `config`, and applies an
   * update that it plans. `retentionPolicyName` names the account-level
   * policy that sets the retention, if any.
   * Returns the decision and the calls that change the log group.
   */
  async function deployDrift(
    config: { retentionInDays?: 30 },
    retentionInDays: number | undefined,
    retentionPolicyName?: string,
  ) {
    const calls = mockClient({
      describeLogGroups: () => ({
        logGroups: [
          {
            logGroupName: "/aws/lambda/app",
            retentionInDays,
            retentionPolicyName,
          },
        ],
      }),
    });
    const key = { logGroupName: "/aws/lambda/app" };
    const params = { ...key, ...config };
    const output = await logGroup.read!(key);
    const action = decideDriftAction({
      resource: logGroup,
      params,
      driftRead: { kind: "present", output: output as any, invalidFields: [] },
    });
    if (action.decision === "drift-update") {
      await logGroup.update!(key, action.patch as any, params, {} as any);
    }
    return {
      decision: action.decision,
      changes: calls.filter(({ method }) => method !== "describeLogGroups"),
    };
  }

  it("puts the configured retention back on a log group whose retention was removed", async () => {
    await expect(
      deployDrift({ retentionInDays: 30 }, undefined),
    ).resolves.toEqual({
      decision: "drift-update",
      changes: [
        {
          method: "putRetentionPolicy",
          input: { logGroupName: "/aws/lambda/app", retentionInDays: 30 },
        },
      ],
    });
  });

  it("deletes a retention policy that config does not set", async () => {
    await expect(deployDrift({}, 30)).resolves.toEqual({
      decision: "drift-update",
      changes: [
        {
          method: "deleteRetentionPolicy",
          input: { logGroupName: "/aws/lambda/app" },
        },
      ],
    });
  });

  it.each([{ retentionInDays: 30 } as const, {}])(
    "plans nothing for the config %j when an account-level policy sets the retention",
    async (config) => {
      await expect(deployDrift(config, 7, "account-policy")).resolves.toEqual({
        decision: "noop",
        changes: [],
      });
    },
  );

  it("plans nothing when neither config nor AWS sets a retention", async () => {
    await expect(deployDrift({}, undefined)).resolves.toEqual({
      decision: "noop",
      changes: [],
    });
  });
});

describe("LambdaLogGroup create", () => {
  it("creates the log group without its retention, and sets no retention policy when config has none", async () => {
    const calls = mockClient();

    await logGroup.create({ logGroupName: params.logGroupName });

    expect(calls).toEqual([
      {
        method: "createLogGroup",
        input: { logGroupName: "/aws/lambda/app" },
      },
    ]);
  });

  it("sets the retention after it creates the log group", async () => {
    const calls = mockClient();

    await logGroup.create(params);

    expect(calls).toEqual([
      {
        method: "createLogGroup",
        input: { logGroupName: "/aws/lambda/app" },
      },
      {
        method: "putRetentionPolicy",
        input: { logGroupName: "/aws/lambda/app", retentionInDays: 7 },
      },
    ]);
  });

  it("leaves out an empty map of tags, which AWS refuses", async () => {
    const calls = mockClient();

    await logGroup.create({ logGroupName: params.logGroupName, tags: {} });

    expect(calls).toStrictEqual([
      {
        method: "createLogGroup",
        input: { logGroupName: "/aws/lambda/app" },
      },
    ]);
  });

  it("creates the log group with its tags", async () => {
    const calls = mockClient();
    const tags = { team: "a" };

    await logGroup.create({ logGroupName: params.logGroupName, tags });

    expect(calls).toEqual([
      {
        method: "createLogGroup",
        input: { logGroupName: "/aws/lambda/app", tags },
      },
    ]);
  });

  const tagsOf = (count: number) =>
    Object.fromEntries(Array.from({ length: count }, (_, i) => [`k${i}`, ""]));

  it.each([
    ["51 tags", tagsOf(51)],
    ["an empty key", { "": "a" }],
    ["a key of 129 characters", { ["k".repeat(129)]: "a" }],
    ["a key with a character that AWS refuses", { "a*b": "a" }],
    ["a key that starts with aws:", { "aws:team": "a" }],
    ["a value of 257 characters", { team: "v".repeat(257) }],
    ["a value with a character that AWS refuses", { team: "a*b" }],
  ])("refuses %s when it is declared", (_, tags) => {
    expect(
      () => new LambdaLogGroup("log-group:tags", { config: { tags } }),
    ).toThrow("Invalid tags");
  });

  it.each([
    ["no tags", {}],
    ["50 tags", tagsOf(50)],
    ["a key of 128 characters", { ["k".repeat(128)]: "a" }],
    ["a value of 256 characters", { team: "v".repeat(256) }],
    ["every kind of character", { "É 1_.:/=+-@": "É 1_.:/=+-@" }],
  ])("accepts %s", (_, tags) => {
    expect(
      () => new LambdaLogGroup("log-group:tags", { config: { tags } }),
    ).not.toThrow();
  });

  it.each([
    ["a key ID", "1234abcd-12ab-34cd-56ef-1234567890ab"],
    ["an alias name", "alias/logs"],
    ["an empty string", ""],
    ["more than 256 characters", `arn:aws:kms:${"a".repeat(256)}`],
  ])("refuses %s as the KMS key when it is declared", (_, kmsKeyId) => {
    expect(
      () => new LambdaLogGroup("log-group:kms", { config: { kmsKeyId } }),
    ).toThrow("Invalid kmsKeyId");
  });

  it("accepts the ARN of a KMS key", () => {
    const kmsKeyId = "arn:aws:kms:eu-west-1:123456789012:key/a";
    expect(
      () => new LambdaLogGroup("log-group:kms", { config: { kmsKeyId } }),
    ).not.toThrow();
  });

  it.each([0, 2, 3650])(
    "refuses the retention %j, which the blueprint doesn't list, when it is declared",
    (retentionInDays) => {
      expect(
        () =>
          new LambdaLogGroup("log-group:retention", {
            config: { retentionInDays: retentionInDays as any },
          }),
      ).toThrow("Invalid retentionInDays");
    },
  );

  it("reports a failure after the log group was created as unknown", async () => {
    mockClient({
      putRetentionPolicy: () => {
        throw awsError(AwsPermissionError, "PutRetentionPolicy", {
          code: "AccessDeniedException",
          message: "access denied",
        });
      },
    });

    await expect(logGroup.create(params)).rejects.toSatisfy(
      ResourceCreationUnknownError.is,
    );
  });

  it("reports a throttled call after the log group was created as unknown, not as pending", async () => {
    mockClient({
      putRetentionPolicy: () => {
        throw awsError(
          AwsUnavailableError,
          "PutRetentionPolicy",
          { code: "ThrottlingException", message: "Rate exceeded" },
          { kind: "retry", code: "ThrottlingException" },
        );
      },
    });

    await expect(logGroup.create(params)).rejects.toSatisfy(
      ResourceCreationUnknownError.is,
    );
  });

  it("reports a log group that already exists as ResourceAlreadyExistsError", async () => {
    mockClient({
      createLogGroup: () => {
        throw awsError(
          AwsAlreadyExistsError,
          "CreateLogGroup",
          {
            code: "ResourceAlreadyExistsException",
            message: "The specified log group already exists",
          },
          { kind: "already exists", code: "ResourceAlreadyExistsException" },
        );
      },
    });

    await expect(logGroup.create(params)).rejects.toSatisfy(
      ResourceAlreadyExistsError.is,
    );
  });

  it("reports a create that failed before AWS answered as unknown", async () => {
    mockClient({
      createLogGroup: () => {
        throw new AwsNetworkError({
          service: "cloudwatch-logs",
          call: "CreateLogGroup",
          message: "CreateLogGroup failed before AWS answered: socket hang up",
        });
      },
    });

    await expect(logGroup.create(params)).rejects.toSatisfy(
      ResourceCreationUnknownError.is,
    );
  });

  it("reports a cancelled create as unknown", async () => {
    mockClient({
      createLogGroup: () => {
        throw new AwsCancelledError({
          service: "cloudwatch-logs",
          call: "CreateLogGroup",
          message: "CreateLogGroup was cancelled",
        });
      },
    });

    await expect(logGroup.create(params)).rejects.toSatisfy(
      ResourceCreationUnknownError.is,
    );
  });

  it("fails a create whose error came before the call with the error unchanged", async () => {
    const error = new Error("Region is missing");
    mockClient({
      createLogGroup: () => {
        throw error;
      },
    });

    await expect(logGroup.create(params)).rejects.toBe(error);
  });

  it("fails a create that AWS refused with its error unchanged", async () => {
    const error = awsError(AwsError, "CreateLogGroup", {
      code: "LimitExceededException",
      message: "Too many log groups",
    });
    mockClient({
      createLogGroup: () => {
        throw error;
      },
    });

    await expect(logGroup.create(params)).rejects.toBe(error);
  });
});

describe("LambdaLogGroup read", () => {
  const key = { logGroupName: "/aws/lambda/app" };

  it("reads the log group with the exact name, not one that shares its prefix", async () => {
    mockClient({
      describeLogGroups: () => ({
        logGroups: [
          { logGroupName: "/aws/lambda/app-2", retentionInDays: 30 },
          { logGroupName: "/aws/lambda/app", retentionInDays: 7 },
        ],
      }),
    });

    await expect(logGroup.read!(key)).resolves.toEqual({
      logGroupName: "/aws/lambda/app",
      retentionInDays: 7,
    });
  });

  it("reads a log group whose events never expire with a null retention", async () => {
    mockClient({
      describeLogGroups: () => ({
        logGroups: [{ logGroupName: "/aws/lambda/app" }],
      }),
    });

    await expect(logGroup.read!(key)).resolves.toEqual({
      logGroupName: "/aws/lambda/app",
      retentionInDays: null,
    });
  });

  it("leaves out a retention that an account-level policy sets", async () => {
    mockClient({
      describeLogGroups: () => ({
        logGroups: [
          {
            logGroupName: "/aws/lambda/app",
            retentionInDays: 30,
            retentionPolicyName: "account-policy",
          },
        ],
      }),
    });

    await expect(logGroup.read!(key)).resolves.toStrictEqual({
      logGroupName: "/aws/lambda/app",
    });
  });

  it("reads a retention that the blueprint doesn't list as it is", async () => {
    mockClient({
      describeLogGroups: () => ({
        logGroups: [{ logGroupName: "/aws/lambda/app", retentionInDays: 2 }],
      }),
    });

    await expect(logGroup.read!(key)).resolves.toEqual({
      logGroupName: "/aws/lambda/app",
      retentionInDays: 2,
    });
  });

  it("reports a missing log group as not found", async () => {
    mockClient({
      describeLogGroups: () => ({
        logGroups: [{ logGroupName: "/aws/lambda/app-2" }],
      }),
    });

    await expect(logGroup.read!(key)).rejects.toSatisfy(
      ResourceNotFoundError.is,
    );
  });

  it("reports an answer without a list of log groups as not found", async () => {
    mockClient({ describeLogGroups: () => ({}) });

    await expect(logGroup.read!(key)).rejects.toSatisfy(
      ResourceNotFoundError.is,
    );
  });
});

describe("LambdaLogGroup delete", () => {
  const key = { logGroupName: "/aws/lambda/app" };

  it("deletes a log group that is gone without an error", async () => {
    mockClient({
      deleteLogGroup: () => {
        throw awsError(
          AwsError,
          "DeleteLogGroup",
          {
            code: "ResourceNotFoundException",
            message: "The specified log group does not exist.",
          },
          { kind: "not found", code: "ResourceNotFoundException" },
        );
      },
    });

    await expect(logGroup.delete(key, {} as any)).resolves.toBeUndefined();
  });

  it("fails the delete of a log group with delete protection", async () => {
    const error = awsError(
      AwsPreconditionError,
      "DeleteLogGroup",
      {
        code: "InvalidParameterException",
        message:
          "LogGroup has delete protection enabled. Disable delete protection before attempting to delete the resource.",
      },
      { kind: "refused", code: "InvalidParameterException" },
    );
    mockClient({
      deleteLogGroup: () => {
        throw error;
      },
    });

    await expect(logGroup.delete(key, {} as any)).rejects.toBe(error);
  });

  it("does not treat a not-found error of another call as a deleted log group", async () => {
    const error = awsError(
      AwsError,
      "DescribeLogGroups",
      { code: "ResourceNotFoundException", message: "Not found" },
      { kind: "not found", code: "ResourceNotFoundException" },
    );
    mockClient({
      deleteLogGroup: () => {
        throw error;
      },
    });

    await expect(logGroup.delete(key, {} as any)).rejects.toBe(error);
  });
});
