import {
  isCredentialMarker,
  isUnknownAfterApply,
  mergeContributions,
  resource,
  ResourceNotFoundError,
  ResourceOperationPendingError,
  type OutputRef,
  type UnknownAfterApply,
} from "@notation/resource";
import { recordSecretValue } from "@notation/utils";
import { matchError } from "@notation/blueprints-core";
import type {
  CreateFunctionInput,
  GetFunctionOutput,
  UpdateFunctionConfigurationInput,
} from "@notation/blueprints-aws-lambda";
import { values } from "@notation/blueprints-aws-lambda/function";
import * as v from "valibot";
import { fromProjectRoot } from "@notation/core/paths";
import crypto from "node:crypto";
import * as nodeFs from "node:fs/promises";
import { lambdaClient } from "src/resources/utils/aws-clients";
import {
  mapToStandardCreateError,
  mapToStandardError,
} from "src/resources/utils/errors";
import { iamPropagationError } from "src/resources/utils/lambda-mutation";
import { nameBase } from "src/id";
import { fs } from "@notation/std/resources";
import type { BundleLike } from "@notation/build/resources";
import { LambdaIamRoleInstance } from "./";

/** The fields of CreateFunction that `LambdaFunction` configures. */
type LambdaFunctionParams = Pick<
  CreateFunctionInput,
  | "FunctionName"
  | "Role"
  | "Runtime"
  | "Handler"
  | "Description"
  | "Timeout"
  | "MemorySize"
  | "Publish"
  | "VpcConfig"
  | "PackageType"
  | "DeadLetterConfig"
  | "KMSKeyArn"
  | "TracingConfig"
  | "Tags"
  | "Layers"
  | "CodeSigningConfigArn"
  | "ImageConfig"
  | "Architectures"
  | "EphemeralStorage"
  | "SnapStart"
  | "LoggingConfig"
> & {
  FileSystemConfigs?: { Arn: string; LocalMountPath: string }[];
} & LambdaCodeParams &
  LambdaEnvironmentParams;

export type LambdaFunctionSchema = {
  Key: { FunctionName: string };
  CreateParams: LambdaFunctionParams;
  UpdateParams: LambdaFunctionParams;
  ReadResult: LambdaFunctionParams & {
    FunctionArn: string;
    RevisionId: string;
    State: (typeof values.State)[number];
    SigningJobArn?: string;
    SigningProfileVersionArn?: string;
  };
};

/**
 * `Variables` is collected, so several contributors, such as the variables
 * that a declaration binds, can add to it.
 */
export type LambdaEnvironment = {
  Variables?: Record<string, string>;
};

type LambdaEnvironmentParams = { Environment?: LambdaEnvironment };

/**
 * The code is uploaded from a file. The params hold the path and hash of the
 * file instead of its bytes, because the reconciler records params.
 */
type LambdaCodeParams = {
  /** The zip archive to upload, relative to the project root. */
  CodeFilePath: string;
  /**
   * A base64 SHA-256 of the archive. AWS reports the same hash of the
   * uploaded code, so a read compares equal when the code is unchanged.
   */
  CodeSha256: string;
};

export type LambdaDependencies = {
  role: LambdaIamRoleInstance;
  zipFile: fs.ZipFileInstance | fs.FileInstance | BundleLike;
};

const lambdaFunction = resource<LambdaFunctionSchema>({
  type: "aws/lambda/LambdaFunction",
  provider: "@notation/aws/resources",
  deletes: false,
});

// Counts a character outside the BMP, such as an emoji, once.
const textUpTo256 = v.pipe(
  v.string(),
  v.regex(/^.{0,256}$/su, "Expected at most 256 characters"),
);

const wholeNumber = (min: number, max: number) =>
  v.pipe(v.number(), v.integer(), v.minValue(min), v.maxValue(max));

const lambdaFunctionSchema = lambdaFunction.defineSchema({
  FunctionName: {
    propertyType: "param",
    presence: "required",
    value: v.string(),
    primaryKey: true,
    // [a-zA-Z0-9-_]
    physicalName: { maxLength: 64, base: nameBase },
  },
  Architectures: {
    propertyType: "param",
    presence: "optional",
    value: v.pipe(
      v.array(v.picklist(values.Architectures)),
      v.length(1, "Expected one architecture"),
    ),
  },
  CodeFilePath: {
    propertyType: "param",
    presence: "required",
    value: v.string(),
    hidden: true,
  },
  CodeSha256: {
    propertyType: "param",
    presence: "required",
    value: v.string(),
  },
  CodeSigningConfigArn: {
    propertyType: "param",
    presence: "optional",
    value: v.string(),
  },
  DeadLetterConfig: {
    propertyType: "param",
    presence: "optional",
    value: v.object({ TargetArn: v.optional(v.string()) }),
  },
  Description: {
    propertyType: "param",
    presence: "optional",
    value: textUpTo256,
  },
  EphemeralStorage: {
    propertyType: "param",
    presence: "optional",
    value: v.object({ Size: wholeNumber(512, 10_240) }),
  },
  Environment: {
    propertyType: "param",
    presence: "optional",
    sensitive: { path: ["Variables", "*"] },
    value: v.object({
      Variables: v.optional(
        v.record(
          v.pipe(
            v.string(),
            v.regex(
              /^[a-zA-Z][a-zA-Z0-9_]+$/,
              "Expected a letter followed by one or more letters, digits or underscores",
            ),
          ),
          v.string(),
        ),
      ),
    }),
    collect: mergeContributions,
  },
  FileSystemConfigs: {
    propertyType: "param",
    presence: "optional",
    value: v.array(v.object({ Arn: v.string(), LocalMountPath: v.string() })),
  },
  FunctionArn: {
    propertyType: "computed",
    presence: "required",
    value: v.string(),
    immutable: true,
  },
  Handler: {
    propertyType: "param",
    presence: "optional",
    value: v.string(),
  },
  ImageConfig: {
    propertyType: "param",
    presence: "optional",
    value: v.object({
      EntryPoint: v.optional(v.array(v.string())),
      Command: v.optional(v.array(v.string())),
      WorkingDirectory: v.optional(v.string()),
    }),
  },
  KMSKeyArn: {
    propertyType: "param",
    presence: "optional",
    value: v.string(),
  },
  Layers: {
    propertyType: "param",
    presence: "optional",
    value: v.pipe(
      v.array(v.string()),
      v.maxLength(5, "Expected at most 5 layers"),
      v.check(
        (layers) =>
          new Set(layers.map((arn) => arn.replace(/:\d+$/, ""))).size ===
          layers.length,
        "Expected at most one version of each layer",
      ),
    ),
  },
  LoggingConfig: {
    propertyType: "param",
    presence: "optional",
    value: v.pipe(
      v.object({
        LogFormat: v.optional(v.picklist(values["LoggingConfig.LogFormat"])),
        ApplicationLogLevel: v.optional(
          v.picklist(values["LoggingConfig.ApplicationLogLevel"]),
        ),
        SystemLogLevel: v.optional(
          v.picklist(values["LoggingConfig.SystemLogLevel"]),
        ),
        LogGroup: v.optional(v.string()),
      }),
      v.check(
        ({ LogFormat, ApplicationLogLevel, SystemLogLevel }) =>
          LogFormat === "JSON" || (!ApplicationLogLevel && !SystemLogLevel),
        'Expected LogFormat "JSON" with a log level',
      ),
    ),
  },
  MemorySize: {
    propertyType: "param",
    presence: "optional",
    value: wholeNumber(128, 10_240),
  },
  PackageType: {
    propertyType: "param",
    presence: "optional",
    value: v.picklist(values.PackageType),
    immutable: true,
  },
  /** Sent to CreateFunction only. Lambda has no call that reads it. */
  Publish: {
    propertyType: "param",
    presence: "optional",
    value: v.boolean(),
  },
  RevisionId: {
    propertyType: "computed",
    presence: "required",
    value: v.string(),
    volatile: true,
  },
  Role: {
    propertyType: "param",
    presence: "required",
    value: v.string(),
  },
  Runtime: {
    propertyType: "param",
    presence: "optional",
    value: v.picklist(values.Runtime),
  },
  SigningJobArn: {
    propertyType: "computed",
    presence: "optional",
    value: v.string(),
  },
  SigningProfileVersionArn: {
    propertyType: "computed",
    presence: "optional",
    value: v.string(),
  },
  SnapStart: {
    propertyType: "param",
    presence: "optional",
    value: v.object({
      ApplyOn: v.optional(v.picklist(values["SnapStart.ApplyOn"])),
    }),
  },
  State: {
    propertyType: "computed",
    presence: "required",
    value: v.picklist(values.State),
  },
  Tags: {
    propertyType: "param",
    presence: "optional",
    value: v.pipe(
      v.record(
        v.pipe(
          v.string(),
          v.regex(
            /^(?!aws:).{1,128}$/isu,
            "Expected a tag key of 1 to 128 characters that doesn't start with aws:",
          ),
        ),
        textUpTo256,
      ),
      v.maxEntries(50, "Expected at most 50 tags"),
    ),
  },
  Timeout: {
    propertyType: "param",
    presence: "optional",
    value: wholeNumber(1, 1_800),
  },
  TracingConfig: {
    propertyType: "param",
    presence: "optional",
    value: v.object({
      Mode: v.optional(v.picklist(values["TracingConfig.Mode"])),
    }),
  },
  VpcConfig: {
    propertyType: "param",
    presence: "optional",
    value: v.pipe(
      v.object({
        SubnetIds: v.optional(v.array(v.string())),
        SecurityGroupIds: v.optional(v.array(v.string())),
        Ipv6AllowedForDualStack: v.optional(v.boolean()),
      }),
      v.check(
        ({ SubnetIds, SecurityGroupIds }) =>
          Boolean(SubnetIds?.length) === Boolean(SecurityGroupIds?.length),
        "Expected both SubnetIds and SecurityGroupIds, or neither",
      ),
    ),
  },
} as const);

/**
 * A Lambda function whose code is a zip archive. Its role and archive come
 * from its dependencies. Read waits until the function is Active and no
 * update is in progress, so a deploy finishes when invocations run the new
 * code and configuration. Delete succeeds when the function is already gone.
 *
 * Follows the blueprint `aws/lambda/function` at version 2.6.0.
 */
export const LambdaFunction = lambdaFunctionSchema
  .defineOperations({
    // A role created just before can't be assumed for some seconds, and a
    // VPC is refused until the role's ec2:CreateNetworkInterface applies, which
    // the function blueprint at 2.6.0 records as about 8 to 17 seconds. So the
    // create waits for IAM rather than fail. Read waits for the new function
    // to leave Pending.
    create: async (params) => {
      const { CodeFilePath, Environment, ...functionParams } = params;
      const code = await readCode(CodeFilePath, params.CodeSha256);
      try {
        await lambdaClient().createFunction({
          ...functionParams,
          Environment: encodeEnvironment(params.FunctionName, Environment),
          Code: { ZipFile: code },
        });
      } catch (error) {
        throw iamPropagationError(error) ?? mapToStandardCreateError(error);
      }
    },

    read: async (key, _context, params) => {
      const lambda = lambdaClient();
      let output: GetFunctionOutput;
      try {
        output = await lambda.getFunction(key);
      } catch (error) {
        const known = matchError(error, lambda.getFunction);
        if (known?.kind === "not found") {
          throw new ResourceNotFoundError("Lambda function was not found", {
            cause: error,
          });
        }
        throw mapToStandardError(error, { known });
      }
      const { Configuration, Tags } = output;
      assertSettled(Configuration);

      let codeSigningConfigArn: string | undefined;
      try {
        const signing = await lambda.getFunctionCodeSigningConfig(key);
        codeSigningConfigArn = signing.CodeSigningConfigArn;
      } catch (error) {
        throw mapToStandardError(error);
      }

      // GetFunction returns shapes with fields that the params don't have.
      // Deploy would see those fields as drift, so each param is returned in
      // the shape that it is configured in.
      const { Environment, SnapStart, VpcConfig } = Configuration;
      return {
        FunctionName: Configuration.FunctionName,
        FunctionArn: Configuration.FunctionArn,
        RevisionId: Configuration.RevisionId,
        State: Configuration.State,
        CodeSha256: Configuration.CodeSha256,
        Role: Configuration.Role,
        Runtime: Configuration.Runtime,
        Handler: Configuration.Handler,
        Description: Configuration.Description,
        Timeout: Configuration.Timeout,
        MemorySize: Configuration.MemorySize,
        PackageType: Configuration.PackageType,
        Architectures: Configuration.Architectures,
        DeadLetterConfig: Configuration.DeadLetterConfig,
        Environment: readEnvironment(Environment, params),
        EphemeralStorage: Configuration.EphemeralStorage,
        FileSystemConfigs: Configuration.FileSystemConfigs?.map(
          ({ Arn, LocalMountPath }) => ({ Arn, LocalMountPath }),
        ),
        ImageConfig: Configuration.ImageConfigResponse?.ImageConfig,
        KMSKeyArn: Configuration.KMSKeyArn,
        Layers: Configuration.Layers?.map((layer) => layer.Arn),
        LoggingConfig: withoutUnsetDefaults(
          Configuration.LoggingConfig,
          params?.LoggingConfig,
          {
            LogFormat: "Text",
            ApplicationLogLevel: "INFO",
            SystemLogLevel: "INFO",
            LogGroup: `/aws/lambda/${Configuration.FunctionName}`,
          },
        ),
        SigningJobArn: Configuration.SigningJobArn,
        SigningProfileVersionArn: Configuration.SigningProfileVersionArn,
        SnapStart: withoutUnsetDefaults(
          { ApplyOn: SnapStart.ApplyOn },
          params?.SnapStart,
          { ApplyOn: "None" },
        ),
        TracingConfig: withoutUnsetDefaults(
          Configuration.TracingConfig,
          params?.TracingConfig,
          { Mode: "PassThrough" },
        ),
        VpcConfig: readVpcConfig(VpcConfig, params?.VpcConfig),
        Tags,
        CodeSigningConfigArn: codeSigningConfigArn,
      };
    },

    // Lambda refuses UpdateFunctionCode while the configuration update before
    // it is in progress. The attempt then ends pending, and the next attempt
    // skips the configuration, which the context records as sent.
    update: async (key, patch, params, _state, context) => {
      const { FunctionName } = key;
      const lambda = lambdaClient();
      const configurationSent = context?.ConfigurationSent === true;
      const configuration = configurationChanges(patch);

      try {
        if ("Tags" in patch) await setTags(FunctionName, params.Tags ?? {});
        if ("CodeSigningConfigArn" in patch) {
          const { CodeSigningConfigArn } = params;
          if (CodeSigningConfigArn) {
            await lambda.putFunctionCodeSigningConfig({
              FunctionName,
              CodeSigningConfigArn,
            });
          } else {
            await lambda.deleteFunctionCodeSigningConfig({ FunctionName });
          }
        }
        if (configuration && !configurationSent) {
          if (configuration.Environment) {
            configuration.Environment = await environmentForUpdate(
              FunctionName,
              configuration.Environment,
            );
          }
          await lambda.updateFunctionConfiguration({
            FunctionName,
            ...configuration,
          });
        }
      } catch (error) {
        throw iamPropagationError(error) ?? mapToStandardError(error);
      }

      // Lambda changes the architecture only with the code.
      if (!("CodeSha256" in patch) && !("Architectures" in patch)) return;
      const code = await readCode(params.CodeFilePath, params.CodeSha256);
      try {
        await lambda.updateFunctionCode({
          FunctionName,
          ZipFile: code,
          // A function without Architectures in config is x86_64.
          Architectures:
            params.Architectures ??
            ("Architectures" in patch ? ["x86_64"] : undefined),
        });
      } catch (error) {
        const mapped = mapToStandardError(error);
        if (!configuration || !ResourceOperationPendingError.is(mapped)) {
          throw mapped;
        }
        throw new ResourceOperationPendingError(mapped.message, {
          retryAfterMs: mapped.retryAfterMs,
          throttled: mapped.throttled,
          callbackContext: { ConfigurationSent: true },
          cause: error,
        });
      }
    },

    delete: async (key) => {
      const lambda = lambdaClient();
      try {
        await lambda.deleteFunction(key);
      } catch (error) {
        const known = matchError(error, lambda.deleteFunction);
        if (known?.kind === "not found") return;
        throw mapToStandardError(error, { known });
      }
    },
  })
  .requireDependencies<LambdaDependencies>()
  .deriveParams(({ config, deps }) => {
    if (!config.Runtime || !config.Handler) {
      throw new Error(
        "A Lambda function whose code is a zip archive needs a Runtime and a Handler.",
      );
    }
    if (config.ImageConfig) {
      throw new Error(
        "Lambda accepts ImageConfig only for a container image, and LambdaFunction deploys a zip archive. Remove ImageConfig.",
      );
    }
    const code: Pick<BundleLike, "outputRef"> = deps.zipFile;
    return {
      PackageType: "Zip",
      CodeFilePath: code.outputRef("filePath") as OutputRef<string>,
      CodeSha256: code.outputRef("fileSha256") as OutputRef<string>,
      Role: deps.role.outputRef("Arn"),
    };
  });

export type LambdaFunctionInstance = InstanceType<typeof LambdaFunction>;

/**
 * Throws a pending error while the function is being created or updated, so
 * that the reconciler reads it again, and an error when the create or the
 * last update failed.
 */
function assertSettled(configuration: GetFunctionOutput["Configuration"]) {
  const { FunctionName, State, LastUpdateStatus } = configuration;
  if (State === "Failed") {
    throw new Error(
      `Lambda function ${FunctionName} failed to create: ${configuration.StateReason}`,
    );
  }
  // An idle function becomes `Inactive` when Lambda reclaims its resources.
  // The function blueprint at 2.6.0 records that only `Pending` blocks
  // UpdateFunctionConfiguration and UpdateFunctionCode, and that an update
  // restores an `Inactive` function, so it counts as settled.
  if (State !== "Active" && State !== "Inactive") {
    throw new ResourceOperationPendingError(
      "Waiting for Lambda to become active",
      { retryAfterMs: 1_000 },
    );
  }
  // While an update is in progress, invocations still run the previous code
  // and configuration.
  if (LastUpdateStatus === "InProgress") {
    throw new ResourceOperationPendingError(
      "Waiting for Lambda to finish updating",
      { retryAfterMs: 1_000 },
    );
  }
  if (LastUpdateStatus === "Failed") {
    throw new Error(
      `The last update of Lambda function ${FunctionName} failed: ${configuration.LastUpdateStatusReason}`,
    );
  }
}

type ConfigurationChanges = Omit<
  UpdateFunctionConfigurationInput,
  "FunctionName" | "RevisionId"
>;

/** The params that UpdateFunctionConfiguration changes. */
const CONFIGURATION_PARAMS = [
  "Role",
  "Handler",
  "Description",
  "Timeout",
  "MemorySize",
  "VpcConfig",
  "Environment",
  "Runtime",
  "DeadLetterConfig",
  "KMSKeyArn",
  "TracingConfig",
  "Layers",
  "FileSystemConfigs",
  "ImageConfig",
  "EphemeralStorage",
  "SnapStart",
  "LoggingConfig",
] as const satisfies readonly (keyof ConfigurationChanges &
  keyof LambdaFunctionParams)[];

/**
 * The request that returns each param to the state of a function that never
 * had it, as the function blueprint at 2.6.0 records. Lambda leaves a param
 * as it is when the request leaves it out. `Role`, `Runtime` and `Handler`
 * aren't here, because a zip function always has them, and neither is
 * `ImageConfig`, because Lambda refuses any value of it for a zip function.
 */
const CLEAR_REQUESTS = {
  Description: "",
  Timeout: 3,
  MemorySize: 128,
  VpcConfig: { SubnetIds: [], SecurityGroupIds: [] },
  Environment: { Variables: {} },
  DeadLetterConfig: { TargetArn: "" },
  KMSKeyArn: "",
  TracingConfig: { Mode: "PassThrough" },
  Layers: [],
  FileSystemConfigs: [],
  EphemeralStorage: { Size: 512 },
  SnapStart: { ApplyOn: "None" },
  LoggingConfig: { LogFormat: "Text" },
} as const;

/**
 * Returns the value to send for a changed param. A param that config removed
 * is cleared, and so is each member that its object leaves out, because
 * Lambda ignores `TracingConfig: {}`, `SnapStart: {}` and `Environment: {}`.
 */
function withClearRequest(
  name: (typeof CONFIGURATION_PARAMS)[number],
  value: unknown,
): unknown {
  const clear = (CLEAR_REQUESTS as Record<string, unknown>)[name];
  if (value === undefined) return clear;
  if (!isPlainObject(clear) || !isPlainObject(value)) return value;
  const set = Object.entries(value).filter(([, entry]) => entry !== undefined);
  return { ...clear, ...Object.fromEntries(set) };
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Leaves out each member of a read object that has its default and that
 * `desired` doesn't set. Lambda returns the defaults of the members that a
 * request left out, and deploy would see them as drift on each deploy.
 */
function withoutUnsetDefaults<T extends object>(
  current: T | undefined,
  desired: T | UnknownAfterApply | undefined,
  defaults: T,
): T | undefined {
  if (!current || !desired || isUnknownAfterApply(desired)) return current;
  return Object.fromEntries(
    Object.entries(current).filter(
      ([name, value]) =>
        desired[name as keyof T] !== undefined ||
        value !== defaults[name as keyof T],
    ),
  ) as T;
}

/**
 * Returns the UpdateFunctionConfiguration fields of the patch, or undefined
 * when the patch changes none of them.
 */
function configurationChanges(
  patch: Partial<LambdaFunctionParams>,
): ConfigurationChanges | undefined {
  const names = CONFIGURATION_PARAMS.filter((name) => name in patch);
  if (names.length === 0) return undefined;
  const changes: ConfigurationChanges = {};
  for (const name of names) {
    Object.assign(changes, { [name]: withClearRequest(name, patch[name]) });
  }
  return changes;
}

/**
 * Returns the read VpcConfig in the shape that config gives it. The function
 * blueprint at 2.6.0 records that a function whose VPC was removed reads
 * empty lists, which is read as no VPC, and that a VPC function reads
 * `Ipv6AllowedForDualStack` `false` when no request set it. That `false` is
 * left out when `desired` doesn't set it, so deploy doesn't compare it with
 * config.
 */
function readVpcConfig(
  current: GetFunctionOutput["Configuration"]["VpcConfig"],
  desired: LambdaFunctionParams["VpcConfig"] | UnknownAfterApply,
): LambdaFunctionParams["VpcConfig"] {
  if (!current) return undefined;
  const { SubnetIds, SecurityGroupIds, Ipv6AllowedForDualStack } = current;
  if (!SubnetIds?.length && !SecurityGroupIds?.length) return undefined;
  const keepsIpv6 =
    Ipv6AllowedForDualStack ||
    isUnknownAfterApply(desired) ||
    desired?.Ipv6AllowedForDualStack !== undefined;
  return {
    SubnetIds,
    SecurityGroupIds,
    ...(keepsIpv6 ? { Ipv6AllowedForDualStack } : {}),
  };
}

type RemoteEnvironment = GetFunctionOutput["Configuration"]["Environment"];

function readVariables(environment: RemoteEnvironment) {
  if (environment?.Error) {
    throw new Error(
      "Lambda could not read the environment variables. Check the function's encryption key and permissions.",
    );
  }
  return environment?.Variables ?? {};
}

// Lambda returns the plaintext, but a read goes into state and the durable
// step log. Keep the marker for each credential that is still present. A
// missing key remains missing, so drift can put it back.
function readEnvironment(
  environment: RemoteEnvironment,
  params?: { Environment?: LambdaEnvironment | UnknownAfterApply },
): LambdaEnvironment | undefined {
  if (!environment && !params?.Environment) return undefined;
  const found = readVariables(environment);
  const expected = isUnknownAfterApply(params?.Environment)
    ? undefined
    : params?.Environment?.Variables;
  return {
    Variables: Object.fromEntries(
      Object.entries(found).map(([name, text]) => {
        const value = expected?.[name];
        if (isCredentialMarker(value)) return [name, value];
        return [name, typeof value === "string" ? text : "[undeclared]"];
      }),
    ),
  };
}

// An unchanged credential reaches update as undefined. Lambda replaces the
// whole map, so copy those entries from the current function for this call.
async function environmentForUpdate(
  FunctionName: string,
  environment: LambdaEnvironment,
) {
  const variables = { ...environment.Variables };
  const kept = Object.keys(variables).filter(
    (key) => variables[key] === undefined,
  );
  if (kept.length > 0) {
    const { Configuration } = await lambdaClient().getFunction({
      FunctionName,
    });
    const current = readVariables(Configuration.Environment);
    for (const name of kept) {
      const value = current[name];
      if (typeof value !== "string") {
        throw new Error(
          `Lambda ${FunctionName} no longer has ${name}. Run deploy again with drift detection.`,
        );
      }
      recordSecretValue(value);
      variables[name] = value;
    }
  }
  return encodeEnvironment(FunctionName, { Variables: variables });
}

/** Makes the function's tags equal to `tags`. */
async function setTags(
  functionName: string,
  tags: Record<string, string>,
): Promise<void> {
  const lambda = lambdaClient();
  const { Configuration, Tags: current = {} } = await lambda.getFunction({
    FunctionName: functionName,
  });
  const Resource = Configuration.FunctionArn;
  // UntagResource refuses an empty list of keys, and TagResource refuses an
  // empty set of tags.
  const removed = Object.keys(current).filter(
    (name) => !Object.hasOwn(tags, name),
  );
  if (removed.length > 0) {
    await lambda.untagResource({ Resource, TagKeys: removed });
  }
  if (Object.keys(tags).length > 0) {
    await lambda.tagResource({ Resource, Tags: tags });
  }
}

/**
 * Reads the archive to upload. A redelivery of the deploy reuses the params
 * that the first delivery recorded, and the file may have changed since then,
 * so the bytes must still match the recorded hash.
 */
async function readCode(filePath: string, expectedSha256: string) {
  const code = await nodeFs.readFile(fromProjectRoot(filePath));
  const actualSha256 = crypto
    .createHash("sha256")
    .update(code)
    .digest("base64");
  if (actualSha256 !== expectedSha256) {
    throw new Error(
      `Lambda code at ${filePath} has SHA-256 ${actualSha256}, but this deploy expects ${expectedSha256}. The file changed after the deploy computed its params; start a new deploy.`,
    );
  }
  return code;
}

/**
 * Lambda's limit on a function's environment variables. Lambda measures the
 * variables as one JSON object.
 */
export const LAMBDA_ENVIRONMENT_MAX_BYTES = 4096;

function encodeEnvironment(
  functionName: string,
  environment: LambdaEnvironment | undefined,
): LambdaEnvironment | undefined {
  if (!environment) return undefined;
  const { Variables } = environment;
  if (Variables === undefined) return {};
  const size = Buffer.byteLength(JSON.stringify(Variables));
  if (size > LAMBDA_ENVIRONMENT_MAX_BYTES) {
    throw new Error(
      `Lambda function ${functionName}: the environment variables are ${size} bytes, over Lambda's limit of ${LAMBDA_ENVIRONMENT_MAX_BYTES} bytes. Bind fewer or shorter values in the declaration's env.`,
    );
  }
  return { Variables };
}

export type LambdaFunctionConfig = NonNullable<
  NonNullable<ConstructorParameters<typeof LambdaFunction>[1]>["config"]
>;
