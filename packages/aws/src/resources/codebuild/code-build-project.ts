// Checking level: standard
import * as v from "valibot";
import {
  isPlainObject,
  isUnknownAfterApply,
  resource,
  ResourceNotFoundError,
  ResourceOperationPendingError,
  type ResourceOperationContext,
} from "@notation/resource";
import { matchError } from "@notation/blueprints-core";
import type {
  BatchGetProjectsOutput,
  CreateProjectInput,
  UpdateProjectInput,
} from "@notation/blueprints-aws-codebuild";
import { codeBuildClient } from "src/resources/codebuild/client";
import { tagsValue } from "src/resources/tags";
import { inConfigOrder } from "src/resources/utils/config-order";
import { declaredMembers } from "src/resources/utils/declared-members";
import {
  awsCallMayHaveTakenEffect,
  mapToStandardCreateError,
  mapToStandardError,
} from "src/resources/utils/errors";
import { optionalPackage } from "src/resources/utils/optional-package";
import { tagList, tagsOfList, type Tags } from "src/resources/utils/tags";
import { keepContext, waiting } from "src/resources/utils/wait";

const values = (
  await optionalPackage(
    "codebuild",
    () => import("@notation/blueprints-aws-codebuild/project"),
  )
).values;

const text = v.pipe(v.string(), v.minLength(1));
const wholeNumber = (min: number, max = Number.MAX_SAFE_INTEGER) =>
  v.pipe(v.number(), v.integer(), v.minValue(min), v.maxValue(max));

/** A file in the source or in S3, in contrast to the text of a buildspec. */
const isBuildspecFile = (buildspec: string) => /^[^\s:{]+$/.test(buildspec);
const isBuildspecArn = (buildspec: string) =>
  /^arn:[^:\s]+:s3:::\S+$/.test(buildspec);
/** A URL such as `https://user:token@example.com`. */
const hasCredential = (location: string) => /\/\/[^/]*@/.test(location);

const source = {
  type: v.picklist(values["source.type"]),
  location: v.optional(
    v.pipe(
      v.string(),
      v.check(
        (location) => !hasCredential(location),
        "Expected a location without a user name or token, because the state would store it as plain text. Use auth instead.",
      ),
    ),
  ),
  gitCloneDepth: v.optional(wholeNumber(0)),
  gitSubmodulesConfig: v.optional(
    v.strictObject({ fetchSubmodules: v.boolean() }),
  ),
  buildspec: v.optional(
    v.pipe(
      v.string(),
      v.check(
        (buildspec) => isBuildspecFile(buildspec) || isBuildspecArn(buildspec),
        "Expected the path of a file in the source, or the ARN of a file in S3. The text of a buildspec isn't supported, because the state would store a secret in it as plain text.",
      ),
    ),
  ),
  auth: v.optional(
    v.strictObject({
      type: v.picklist(
        ["CODECONNECTIONS", "SECRETS_MANAGER"],
        "Expected CODECONNECTIONS or SECRETS_MANAGER",
      ),
      resource: v.pipe(v.string(), v.regex(/^arn:/, "Expected an ARN")),
    }),
  ),
  reportBuildStatus: v.optional(v.boolean()),
  buildStatusConfig: v.optional(
    v.strictObject({
      context: v.optional(text),
      targetUrl: v.optional(text),
    }),
  ),
  insecureSsl: v.optional(v.boolean()),
};

const artifacts = {
  type: v.picklist(values["artifacts.type"]),
  location: v.optional(text),
  path: v.optional(v.string()),
  namespaceType: v.optional(v.picklist(values["artifacts.namespaceType"])),
  name: v.optional(text),
  packaging: v.optional(v.picklist(values["artifacts.packaging"])),
  overrideArtifactName: v.optional(v.boolean()),
  encryptionDisabled: v.optional(v.boolean()),
  bucketOwnerAccess: v.optional(
    v.picklist(values["artifacts.bucketOwnerAccess"]),
  ),
};

const secondarySourceVersions = v.pipe(
  v.array(v.strictObject({ sourceIdentifier: text, sourceVersion: text })),
  v.maxLength(12),
);

const cache = v.strictObject({
  type: v.picklist(values["cache.type"]),
  location: v.optional(text),
  modes: v.optional(v.array(v.picklist(values["cache.modes"]))),
  cacheNamespace: v.optional(text),
});

const environment = v.strictObject({
  type: v.picklist(values["environment.type"]),
  image: text,
  computeType: v.picklist(values["environment.computeType"]),
  computeConfiguration: v.optional(
    v.strictObject({
      vCpu: v.optional(wholeNumber(0)),
      memory: v.optional(wholeNumber(0)),
      disk: v.optional(wholeNumber(0)),
      machineType: v.optional(
        v.picklist(values["environment.computeConfiguration.machineType"]),
      ),
      instanceType: v.optional(text),
    }),
  ),
  fleet: v.optional(v.strictObject({ fleetArn: text })),
  environmentVariables: v.optional(
    v.array(
      v.strictObject({
        name: text,
        type: v.picklist(
          ["PARAMETER_STORE", "SECRETS_MANAGER"],
          "Expected PARAMETER_STORE or SECRETS_MANAGER. A PLAINTEXT variable isn't supported, because the state would store a secret in it as plain text.",
        ),
        value: text,
      }),
    ),
  ),
  privilegedMode: v.optional(v.boolean()),
  certificate: v.optional(text),
  registryCredential: v.optional(
    v.strictObject({
      credential: text,
      credentialProvider: v.picklist(
        values["environment.registryCredential.credentialProvider"],
      ),
    }),
  ),
  imagePullCredentialsType: v.optional(
    v.picklist(values["environment.imagePullCredentialsType"]),
  ),
  dockerServer: v.optional(
    v.strictObject({
      computeType: v.picklist(values["environment.dockerServer.computeType"]),
      securityGroupIds: v.optional(v.pipe(v.array(text), v.maxLength(5))),
    }),
  ),
  hostKernel: v.optional(v.picklist(values["environment.hostKernel"])),
});

const vpcConfig = v.strictObject({
  vpcId: text,
  subnets: v.pipe(v.array(text), v.minLength(1), v.maxLength(16)),
  securityGroupIds: v.pipe(v.array(text), v.minLength(1), v.maxLength(5)),
});

const logStatus = v.picklist(values["logsConfig.cloudWatchLogs.status"]);
const logsConfig = v.strictObject({
  cloudWatchLogs: v.optional(
    v.strictObject({
      status: logStatus,
      groupName: v.optional(text),
      streamName: v.optional(text),
    }),
  ),
  s3Logs: v.optional(
    v.strictObject({
      status: logStatus,
      location: v.optional(text),
      encryptionDisabled: v.optional(v.boolean()),
      bucketOwnerAccess: v.optional(
        v.picklist(values["logsConfig.s3Logs.bucketOwnerAccess"]),
      ),
    }),
  ),
});

const fileSystemLocations = v.array(
  v.strictObject({
    type: v.picklist(values["fileSystemLocations[].type"]),
    location: text,
    mountPoint: text,
    identifier: text,
    mountOptions: v.optional(text),
  }),
);

const buildBatchConfig = v.strictObject({
  serviceRole: text,
  combineArtifacts: v.optional(v.boolean()),
  restrictions: v.optional(
    v.strictObject({
      maximumBuildsAllowed: v.optional(wholeNumber(1)),
      computeTypesAllowed: v.optional(v.array(text)),
      fleetsAllowed: v.optional(v.array(text)),
    }),
  ),
  timeoutInMins: v.optional(wholeNumber(5, 2160)),
  batchReportMode: v.optional(
    v.picklist(values["buildBatchConfig.batchReportMode"]),
  ),
});

const sourceValue = v.strictObject(source);
const secondarySources = v.pipe(
  v.array(v.strictObject({ ...source, sourceIdentifier: text })),
  v.maxLength(12),
);
const artifactsValue = v.strictObject(artifacts);
const secondaryArtifacts = v.pipe(
  v.array(v.strictObject({ ...artifacts, artifactIdentifier: text })),
  v.maxLength(12),
);

export type CodeBuildProjectUpdateParams = {
  Description?: string;
  Source: v.InferOutput<typeof sourceValue>;
  SecondarySources?: v.InferOutput<typeof secondarySources>;
  SourceVersion?: string;
  SecondarySourceVersions?: v.InferOutput<typeof secondarySourceVersions>;
  Artifacts: v.InferOutput<typeof artifactsValue>;
  SecondaryArtifacts?: v.InferOutput<typeof secondaryArtifacts>;
  Cache?: v.InferOutput<typeof cache>;
  Environment: v.InferOutput<typeof environment>;
  ServiceRole: string;
  TimeoutInMinutes?: number;
  QueuedTimeoutInMinutes?: number;
  EncryptionKey?: string;
  VpcConfig?: v.InferOutput<typeof vpcConfig> | null;
  BadgeEnabled?: boolean;
  LogsConfig?: v.InferOutput<typeof logsConfig>;
  FileSystemLocations?: v.InferOutput<typeof fileSystemLocations>;
  BuildBatchConfig?: v.InferOutput<typeof buildBatchConfig> | null;
  ConcurrentBuildLimit?: number | null;
  AutoRetryLimit?: number;
  ProjectVisibility?: (typeof values)["projectVisibility"][number];
  ResourceAccessRole?: string | null;
  Tags?: Tags;
};

export type CodeBuildProjectCreateParams = CodeBuildProjectUpdateParams & {
  Name: string;
};

export type CodeBuildProjectSchema = {
  Key: { Name: string };
  CreateParams: CodeBuildProjectCreateParams;
  UpdateParams: CodeBuildProjectUpdateParams;
  ReadResult: { Arn: string };
};

const codeBuildProject = resource<CodeBuildProjectSchema>({
  type: "aws/codebuild/CodeBuildProject",
  provider: "@notation/aws/resources/codebuild",
  // CodeBuild keeps the builds.
  deletes: "a webhook that was added to the project",
  requireCreateResult: true,
  // Only a new name replaces a project, so both can exist.
  replaceCreatesFirst: true,
});

const DEFAULT_KEY = "alias/aws/s3";
const DEFAULT_LOGS: NonNullable<CodeBuildProjectUpdateParams["LogsConfig"]> = {
  cloudWatchLogs: { status: "ENABLED" },
  s3Logs: { status: "DISABLED" },
};

const optional = { propertyType: "param", presence: "optional" } as const;
const required = { propertyType: "param", presence: "required" } as const;

const codeBuildProjectSchema = codeBuildProject.defineSchema({
  Name: {
    ...required,
    primaryKey: true,
    immutable: true,
    value: v.pipe(
      v.string(),
      v.regex(
        /^[A-Za-z0-9][A-Za-z0-9\-_]{1,149}$/,
        "Expected 2 to 150 letters, digits, hyphens and underscores that start with a letter or digit",
      ),
    ),
  },
  Arn: {
    propertyType: "computed",
    presence: "required",
    immutable: true,
    value: v.string(),
  },
  Description: {
    ...optional,
    value: v.pipe(v.string(), v.maxLength(255)),
    default: "",
  },
  /** `buildspec` is the path of a file, or its ARN in S3. */
  Source: { ...required, value: sourceValue },
  SecondarySources: { ...optional, value: secondarySources, default: [] },
  /** A commit, branch, tag, or S3 object version. */
  SourceVersion: { ...optional, value: v.string(), default: "" },
  SecondarySourceVersions: {
    ...optional,
    value: secondarySourceVersions,
    default: [],
  },
  Artifacts: { ...required, value: artifactsValue },
  SecondaryArtifacts: { ...optional, value: secondaryArtifacts, default: [] },
  Cache: { ...optional, value: cache, default: { type: "NO_CACHE" } },
  /**
   * The machine of a build. A variable only names a parameter of Systems
   * Manager or a secret of Secrets Manager.
   */
  Environment: { ...required, value: environment },
  /** The role of the builds. It must trust `codebuild.amazonaws.com`. */
  ServiceRole: {
    ...required,
    value: v.pipe(v.string(), v.regex(/^arn:/, "Expected the ARN of a role")),
  },
  TimeoutInMinutes: { ...optional, value: wholeNumber(5, 2160), default: 60 },
  QueuedTimeoutInMinutes: {
    ...optional,
    value: wholeNumber(5, 480),
    default: 480,
  },
  /** The KMS key for the artifacts. AWS's own key for S3 is the default. */
  EncryptionKey: { ...optional, value: text, default: DEFAULT_KEY },
  VpcConfig: { ...optional, value: v.nullable(vpcConfig), default: null },
  BadgeEnabled: { ...optional, value: v.boolean(), default: false },
  LogsConfig: { ...optional, value: logsConfig, default: DEFAULT_LOGS },
  FileSystemLocations: {
    ...optional,
    value: fileSystemLocations,
    default: [],
  },
  BuildBatchConfig: {
    ...optional,
    value: v.nullable(buildBatchConfig),
    default: null,
  },
  ConcurrentBuildLimit: {
    ...optional,
    value: v.nullable(wholeNumber(1)),
    default: null,
  },
  AutoRetryLimit: { ...optional, value: wholeNumber(0), default: 0 },
  /** With `PUBLIC_READ`, anyone can read the builds, their logs and artifacts. */
  ProjectVisibility: {
    ...optional,
    value: v.picklist(values.projectVisibility),
    default: "PRIVATE",
  },
  /** The role that reads the logs and artifacts of public builds. */
  ResourceAccessRole: { ...optional, value: v.nullable(text), default: null },
  Tags: { ...optional, value: tagsValue, default: {} },
} as const);

/**
 * A CodeBuild project, which says how to run a build. Create fails when the
 * name is taken, and deploy doesn't take the project over. Delete keeps the
 * builds, and succeeds when the project is already gone.
 *
 * Follows the blueprint `aws/codebuild/project` at version 1.0.0.
 */
export const CodeBuildProject = codeBuildProjectSchema.defineOperations({
  create: async (params, context) =>
    keepContext(context, async () => {
      const { Name } = params;
      let arn = typeof context?.arn === "string" ? context.arn : undefined;
      if (!arn) {
        try {
          const { project } = await codeBuildClient().createProject({
            name: Name,
            ...createSettings(params),
          });
          arn = project?.arn;
        } catch (error) {
          throw (
            roleNotReady(error, context) ??
            (matchError(error)?.kind === "already exists"
              ? new Error(
                  `A project named ${Name} already exists, and Notation can't confirm that this deployment created it. If an earlier deploy was interrupted, it may have made the project. Check it in CodeBuild, and delete it only if it is yours.`,
                  { cause: error },
                )
              : mapToStandardCreateError(error))
          );
        }
      }
      if ((params.ProjectVisibility ?? "PRIVATE") !== "PRIVATE") {
        await publishNew(Name, arn, params, context);
      }
    }),

  read: async ({ Name }, _context, params) => {
    const project = await describe(Name);
    return {
      Name,
      Arn: project.arn,
      ...readSettings(project, params),
    };
  },

  // CodeBuild keeps each field that a request leaves out.
  update: async ({ Name }, patch, params, _state, context) =>
    keepContext(context, async () => {
      const codeBuild = codeBuildClient();
      const request = updateSettings(patch, params);
      if (Object.keys(request).length > 0 && !context?.updated) {
        try {
          await codeBuild.updateProject({ name: Name, ...request });
        } catch (error) {
          throw roleNotReady(error, context) ?? mapToStandardError(error);
        }
      }
      if ("ProjectVisibility" in patch || "ResourceAccessRole" in patch) {
        const { arn } = await describe(Name);
        try {
          await setVisibility(arn, params);
        } catch (error) {
          throw (
            roleNotReady(error, context, { updated: true }) ??
            mapToStandardError(error)
          );
        }
      }
    }),

  // It also succeeds for a project that doesn't exist.
  delete: async ({ Name }) => {
    try {
      await codeBuildClient().deleteProject({ name: Name });
    } catch (error) {
      throw mapToStandardError(error);
    }
  },

  rejectChange: (_previous, _desired, { replace }) =>
    replace
      ? "Replacing the project would remove its webhook, if it has one, and its builds would stay with the old name. Declare another project with a new ID and name, move its triggers, then remove this one."
      : undefined,
});

export type CodeBuildProjectInstance = InstanceType<typeof CodeBuildProject>;

type Params = CodeBuildProjectUpdateParams;
type Project = NonNullable<BatchGetProjectsOutput["projects"]>[number];

async function describe(name: string): Promise<Project> {
  let found;
  try {
    found = await codeBuildClient().batchGetProjects({ names: [name] });
  } catch (error) {
    throw mapToStandardError(error);
  }
  const project = found.projects?.[0];
  if (!project) throw new ResourceNotFoundError("The project was not found");
  return project;
}

/**
 * CodeBuild can't assume a new role for about 10 seconds. It gives the same
 * error for a role with a wrong trust policy, so deploy gives up after a while.
 */
function roleNotReady(
  error: unknown,
  context: ResourceOperationContext | undefined,
  done: ResourceOperationContext = {},
): ResourceOperationPendingError | undefined {
  if (
    matchError(error)?.kind !== "invalid input" ||
    !(error as Error).message.includes(
      "not authorized to perform: sts:AssumeRole",
    )
  ) {
    return undefined;
  }
  return new ResourceOperationPendingError(
    "Waiting for CodeBuild to accept the role",
    {
      retryAfterMs: 2_000,
      cause: error,
      advice: "Check that codebuild.amazonaws.com can assume the service role.",
      callbackContext: { ...context, ...done },
    },
  );
}

/**
 * Makes the builds of a new project public. If CodeBuild refuses, the project
 * is deleted again, because it has no builds and the next deploy couldn't tell
 * it from a project that someone else made.
 */
async function publishNew(
  name: string,
  arn: string | undefined,
  params: Params,
  context: ResourceOperationContext | undefined,
): Promise<void> {
  const projectArn = arn ?? (await describe(name)).arn;
  try {
    await setVisibility(projectArn, params);
  } catch (error) {
    const done = { arn: projectArn };
    if (
      matchError(error)?.kind === "retry" ||
      awsCallMayHaveTakenEffect(error)
    ) {
      throw waiting(`CodeBuild to publish ${name}`, context, done);
    }
    const pending = roleNotReady(error, context, done);
    if (pending) throw pending;
    try {
      await codeBuildClient().deleteProject({ name });
    } catch {
      throw new Error(
        `CodeBuild created ${name}, but Notation couldn't make it public: ${(error as Error).message}. It couldn't delete it either, so delete it yourself before you deploy again.`,
        { cause: error },
      );
    }
    throw error;
  }
}

/** Without a role, the call also removes the role that the project had. */
const setVisibility = (projectArn: string, params: Params) =>
  codeBuildClient().updateProjectVisibility({
    projectArn,
    projectVisibility: params.ProjectVisibility ?? "PRIVATE",
    resourceAccessRole: params.ResourceAccessRole ?? undefined,
  });

const logsOf = (logs: Params["LogsConfig"]) => ({ ...DEFAULT_LOGS, ...logs });

const createSettings = (params: Params): Omit<CreateProjectInput, "name"> => ({
  description: params.Description,
  source: params.Source,
  secondarySources: params.SecondarySources,
  sourceVersion: params.SourceVersion || undefined,
  secondarySourceVersions: params.SecondarySourceVersions,
  artifacts: params.Artifacts,
  secondaryArtifacts: params.SecondaryArtifacts,
  cache: params.Cache,
  environment: params.Environment,
  serviceRole: params.ServiceRole,
  timeoutInMinutes: params.TimeoutInMinutes,
  queuedTimeoutInMinutes: params.QueuedTimeoutInMinutes,
  encryptionKey: params.EncryptionKey,
  vpcConfig: params.VpcConfig ?? undefined,
  badgeEnabled: params.BadgeEnabled,
  logsConfig: logsOf(params.LogsConfig),
  fileSystemLocations: params.FileSystemLocations,
  buildBatchConfig: params.BuildBatchConfig ?? undefined,
  concurrentBuildLimit: params.ConcurrentBuildLimit ?? undefined,
  autoRetryLimit: params.AutoRetryLimit,
  tags: tagList(params.Tags, "key", "value"),
});

/** The fields that changed. One without a value gets the value that clears it. */
function updateSettings(
  patch: Partial<Params>,
  params: Params,
): Omit<UpdateProjectInput, "name"> {
  const all: { [K in keyof Params]-?: Omit<UpdateProjectInput, "name"> } = {
    Description: { description: params.Description ?? "" },
    Source: { source: params.Source },
    SecondarySources: { secondarySources: params.SecondarySources ?? [] },
    SourceVersion: { sourceVersion: params.SourceVersion ?? "" },
    SecondarySourceVersions: {
      secondarySourceVersions: params.SecondarySourceVersions ?? [],
    },
    Artifacts: { artifacts: params.Artifacts },
    SecondaryArtifacts: { secondaryArtifacts: params.SecondaryArtifacts ?? [] },
    Cache: { cache: params.Cache ?? { type: "NO_CACHE" } },
    Environment: { environment: params.Environment },
    ServiceRole: { serviceRole: params.ServiceRole },
    TimeoutInMinutes: { timeoutInMinutes: params.TimeoutInMinutes ?? 60 },
    QueuedTimeoutInMinutes: {
      queuedTimeoutInMinutes: params.QueuedTimeoutInMinutes ?? 480,
    },
    EncryptionKey: { encryptionKey: params.EncryptionKey ?? DEFAULT_KEY },
    VpcConfig: { vpcConfig: params.VpcConfig ?? {} },
    BadgeEnabled: { badgeEnabled: params.BadgeEnabled ?? false },
    LogsConfig: { logsConfig: logsOf(params.LogsConfig) },
    FileSystemLocations: {
      fileSystemLocations: params.FileSystemLocations ?? [],
    },
    BuildBatchConfig: { buildBatchConfig: params.BuildBatchConfig ?? {} },
    ConcurrentBuildLimit: {
      concurrentBuildLimit: params.ConcurrentBuildLimit ?? -1,
    },
    AutoRetryLimit: { autoRetryLimit: params.AutoRetryLimit ?? 0 },
    // UpdateProjectVisibility changes these two.
    ProjectVisibility: {},
    ResourceAccessRole: {},
    Tags: { tags: tagList(params.Tags, "key", "value") ?? [] },
  };
  return Object.assign(
    {},
    ...Object.keys(patch).map((name) => all[name as keyof Params]),
  );
}

// What CodeBuild returns for a member that the config leaves out.
const DEFAULT_MEMBERS: Record<string, unknown> = {
  "Environment.imagePullCredentialsType": "CODEBUILD",
  "BuildBatchConfig.timeoutInMins": 2160,
  "BuildBatchConfig.restrictions.maximumBuildsAllowed": 100,
  "LogsConfig.cloudWatchLogs.status": "ENABLED",
  "LogsConfig.s3Logs.status": "DISABLED",
};

/** Whether a member has the value that it has when the config leaves it out. */
function isDefault(path: string, value: unknown): boolean {
  if (path in DEFAULT_MEMBERS) return value === DEFAULT_MEMBERS[path];
  if (Array.isArray(value)) return value.length === 0;
  if (isPlainObject(value)) {
    return Object.entries(value).every(
      ([name, entry]) => entry == null || isDefault(`${path}.${name}`, entry),
    );
  }
  return value === false || value === 0 || value === "" || value === "NONE";
}

/**
 * The settings as config would declare them. A member that config leaves out
 * only shows up if it differs from CodeBuild's default, so deploy still finds
 * a change such as a privileged mode that someone turned on.
 */
function readSettings(project: Project, params: Partial<Params> | undefined) {
  const { environment, buildBatchConfig, vpcConfig } = project;
  const dockerServer = environment.dockerServer && {
    computeType: environment.dockerServer.computeType,
    securityGroupIds: environment.dockerServer.securityGroupIds,
  };
  const read = {
    Description: project.description ?? "",
    Source: readSource(project.source),
    SecondarySources: (project.secondarySources ?? []).map(readSource),
    SourceVersion: project.sourceVersion ?? "",
    SecondarySourceVersions: project.secondarySourceVersions ?? [],
    Artifacts: readArtifacts(project),
    SecondaryArtifacts: project.secondaryArtifacts ?? [],
    Cache: project.cache ?? { type: "NO_CACHE" },
    Environment: {
      ...environment,
      dockerServer,
      environmentVariables: (environment.environmentVariables ?? []).map(
        readVariable,
      ),
    },
    ServiceRole: project.serviceRole,
    TimeoutInMinutes: project.timeoutInMinutes ?? 60,
    QueuedTimeoutInMinutes: project.queuedTimeoutInMinutes ?? 480,
    EncryptionKey: readKey(project.encryptionKey, params?.EncryptionKey),
    VpcConfig: vpcConfig?.vpcId ? vpcConfig : null,
    BadgeEnabled: project.badge?.badgeEnabled ?? false,
    LogsConfig: { ...DEFAULT_LOGS, ...project.logsConfig },
    FileSystemLocations: project.fileSystemLocations ?? [],
    BuildBatchConfig: buildBatchConfig?.serviceRole ? buildBatchConfig : null,
    ConcurrentBuildLimit: project.concurrentBuildLimit ?? null,
    AutoRetryLimit: project.autoRetryLimit ?? 0,
    ProjectVisibility: project.projectVisibility,
    ResourceAccessRole: project.resourceAccessRole ?? null,
  };
  const declared = {
    LogsConfig: DEFAULT_LOGS,
    ...Object.fromEntries(
      Object.entries(params ?? {}).filter(([, value]) => value !== undefined),
    ),
  } as Partial<Params>;
  const members = Object.fromEntries(
    Object.entries(read).map(([name, value]) => [
      name,
      declaredMembers(
        value,
        declared[name as keyof Params],
        { isDefault },
        name,
      ),
    ]),
  );
  return {
    ...(inConfigOrder(members, declared, [
      "VpcConfig.subnets",
      "VpcConfig.securityGroupIds",
      "Cache.modes",
      "Environment.dockerServer.securityGroupIds",
      "BuildBatchConfig.restrictions.computeTypesAllowed",
      "BuildBatchConfig.restrictions.fleetsAllowed",
    ]) as unknown as Params),
    Tags: tagsOfList(project.tags, "key", "value"),
  };
}

/** Hides what can hold a secret, because state and the step log keep a read. */
function readSource<T extends Project["source"]>(read: T): T {
  const { location, buildspec, auth } = read;
  return {
    ...read,
    ...(location && hasCredential(location) && { location: "[hidden]" }),
    ...(buildspec &&
      !isBuildspecFile(buildspec) &&
      !isBuildspecArn(buildspec) && { buildspec: "[inline buildspec]" }),
    ...(auth?.type === "OAUTH" && { auth: { type: auth.type } }),
  };
}

const readVariable = <T extends { type?: string; value: string }>(
  variable: T,
): T =>
  variable.type === "PARAMETER_STORE" || variable.type === "SECRETS_MANAGER"
    ? variable
    : { ...variable, type: "PLAINTEXT", value: "[hidden]" };

/** With CodePipeline, CodeBuild gives the artifacts the name of the project. */
function readArtifacts({ artifacts, name }: Project): Project["artifacts"] {
  if (artifacts.type !== "CODEPIPELINE" || artifacts.name !== name) {
    return artifacts;
  }
  const { name: _, ...rest } = artifacts;
  return rest;
}

/** CodeBuild returns the ARN of a key that config names by its alias. */
function readKey(read: string | undefined, declared: unknown): string {
  if (!read || read.endsWith(`:${DEFAULT_KEY}`)) return DEFAULT_KEY;
  return typeof declared === "string" &&
    !isUnknownAfterApply(declared) &&
    read.endsWith(`:${declared}`)
    ? declared
    : read;
}
