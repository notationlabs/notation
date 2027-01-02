// Checking level: untested
import * as v from "valibot";
import {
  resource,
  ResourceNotFoundError,
  type ResourceOpts,
} from "@notation/resource";
import { matchError, errorMetadata } from "@notation/blueprints-core";
import type {
  RegisterDaemonTaskDefinitionInput,
  DescribeDaemonTaskDefinitionOutput,
} from "@notation/blueprints-aws-ecs";
import { optionalPackage } from "src/resources/utils/optional-package";
import {
  mapToStandardCreateError,
  mapToStandardError,
} from "src/resources/utils/errors";
import { ecsClient } from "src/resources/ecs/client";
import {
  hideContainerValues,
  revealContainerValues,
} from "src/resources/ecs/container-values";
import { checkState, keepContext, waiting } from "src/resources/utils/wait";
import { replaceTags, tagList, tagsOfList } from "src/resources/utils/tags";

const values = (
  await optionalPackage(
    "ecs",
    () => import("@notation/blueprints-aws-ecs/daemon-task-definition"),
  )
).values;

export type ECSDaemonTaskDefinitionKey = {
  DaemonTaskDefinitionArn: string;
};

export type ECSDaemonTaskDefinitionCreateParams = {
  Family: string;
  TaskRoleArn?: string;
  ExecutionRoleArn?: string;
  ContainerDefinitions: v.InferOutput<
    (typeof ecsDaemonTaskDefinitionItems)["ContainerDefinitions"]["value"]
  >;
  Cpu?: string;
  Memory?: string;
  Volumes?: v.InferOutput<
    (typeof ecsDaemonTaskDefinitionItems)["Volumes"]["value"]
  >;
  Tags?: Record<string, string>;
  PidMode?: (typeof values)["pidMode"][number];
  IpcMode?: (typeof values)["ipcMode"][number];
};

export type ECSDaemonTaskDefinitionUpdateParams = {
  Tags?: Record<string, string>;
};

export type ECSDaemonTaskDefinitionReadResult = {};

export type ECSDaemonTaskDefinitionSchema = {
  Key: ECSDaemonTaskDefinitionKey;
  CreateParams: ECSDaemonTaskDefinitionCreateParams;
  UpdateParams: ECSDaemonTaskDefinitionUpdateParams;
  ReadResult: ECSDaemonTaskDefinitionReadResult;
};

const ecsDaemonTaskDefinition = resource<ECSDaemonTaskDefinitionSchema>({
  type: "aws/ecs/ECSDaemonTaskDefinition",
  provider: "@notation/aws/resources/ecs",
  deletes: false,
  untested: true,
});

const ecsDaemonTaskDefinitionItems = {
  /** The full Amazon Resource Name (ARN) of the registered daemon task definition. */
  DaemonTaskDefinitionArn: {
    propertyType: "computed",
    presence: "required",
    primaryKey: true,
    value: v.string(),
  },
  /** You must specify a family for a daemon task definition. */
  Family: {
    propertyType: "param",
    presence: "required",
    immutable: true,
    value: v.string(),
  },
  /** The short name or full Amazon Resource Name (ARN) of the IAM role that containers in this daemon task can assume. */
  TaskRoleArn: {
    propertyType: "param",
    presence: "optional",
    immutable: true,
    value: v.string(),
  },
  /** The Amazon Resource Name (ARN) of the task execution role that grants the Amazon ECS container agent permission to make Amazon Web Services API calls on your behalf. */
  ExecutionRoleArn: {
    propertyType: "param",
    presence: "optional",
    immutable: true,
    value: v.string(),
  },
  /** A list of container definitions in JSON format that describe the containers that make up your daemon task. */
  ContainerDefinitions: {
    propertyType: "param",
    presence: "required",
    immutable: true,
    value: v.array(
      v.object({
        /** The name of the container. */
        name: v.optional(v.string()),
        /** The image used to start the container. */
        image: v.string(),
        /** The amount (in MiB) of memory to present to the container. */
        memory: v.optional(v.pipe(v.number(), v.integer())),
        /** The soft limit (in MiB) of memory to reserve for the container. */
        memoryReservation: v.optional(v.pipe(v.number(), v.integer())),
        /** The private repository authentication credentials to use. */
        repositoryCredentials: v.optional(
          v.object({
            /** The Amazon Resource Name (ARN) of the secret containing the private repository credentials. */
            credentialsParameter: v.string(),
          }),
        ),
        /** The container health check command and associated configuration parameters for the container. */
        healthCheck: v.optional(
          v.object({
            /** A string array representing the command that the container runs to determine if it is healthy. */
            command: v.array(v.string()),
            /** The time period in seconds between each health check execution. */
            interval: v.optional(v.pipe(v.number(), v.integer())),
            /** The time period in seconds to wait for a health check to succeed before it is considered a failure. */
            timeout: v.optional(v.pipe(v.number(), v.integer())),
            /** The number of times to retry a failed health check before the container is considered unhealthy. */
            retries: v.optional(v.pipe(v.number(), v.integer())),
            /** The optional grace period to provide containers time to bootstrap before failed health checks count towards the maximum number of retries. */
            startPeriod: v.optional(v.pipe(v.number(), v.integer())),
          }),
        ),
        /** The number of cpu units reserved for the container. */
        cpu: v.optional(v.pipe(v.number(), v.integer())),
        /** If the essential parameter of a container is marked as true, and that container fails or stops for any reason, all other containers that are part of the task are stopped. */
        essential: v.optional(v.boolean()),
        /** The entry point that's passed to the container. */
        entryPoint: v.optional(v.array(v.string())),
        /** The command that's passed to the container. */
        command: v.optional(v.array(v.string())),
        /** The working directory to run commands inside the container in. */
        workingDirectory: v.optional(v.string()),
        /** The environment variables to pass to the container. State holds a hash of each value. */
        environment: v.optional(
          v.array(
            v.object({
              /** The name of the variable. */
              name: v.string(),
              /** The value of the variable. */
              value: v.string(),
            }),
          ),
        ),
        /** A list of files containing the environment variables to pass to a container. */
        environmentFiles: v.optional(
          v.array(
            v.object({
              /** The Amazon Resource Name (ARN) of the Amazon S3 object containing the environment variable file. */
              value: v.string(),
              /** The file type to use. */
              type: v.picklist(
                values["containerDefinitions[].environmentFiles[].type"],
              ),
            }),
          ),
        ),
        /** The secrets to pass to the container. */
        secrets: v.optional(
          v.array(
            v.object({
              /** The name of the secret. */
              name: v.string(),
              /** The secret to expose to the container. */
              valueFrom: v.string(),
            }),
          ),
        ),
        /** When this parameter is true, the container is given read-only access to its root file system. */
        readonlyRootFilesystem: v.optional(v.boolean()),
        /** The mount points for data volumes in your container. */
        mountPoints: v.optional(
          v.array(
            v.object({
              /** The name of the volume to mount. */
              sourceVolume: v.optional(v.string()),
              /** The path on the container to mount the host volume at. */
              containerPath: v.optional(v.string()),
              /** If this value is true, the container has read-only access to the volume. */
              readOnly: v.optional(v.boolean()),
            }),
          ),
        ),
        /** The log configuration specification for the container. */
        logConfiguration: v.optional(
          v.object({
            /** The log driver to use for the container. */
            logDriver: v.picklist(
              values["containerDefinitions[].logConfiguration.logDriver"],
            ),
            /** The options of the log driver. State holds a hash of each one that can hold a secret. */
            options: v.optional(v.record(v.string(), v.string())),
            /** The secrets to pass to the log configuration. */
            secretOptions: v.optional(
              v.array(
                v.object({
                  /** The name of the secret. */
                  name: v.string(),
                  /** The secret to expose to the container. */
                  valueFrom: v.string(),
                }),
              ),
            ),
          }),
        ),
        /** The FireLens configuration for the container. */
        firelensConfiguration: v.optional(
          v.object({
            /** The log router to use. */
            type: v.picklist(
              values["containerDefinitions[].firelensConfiguration.type"],
            ),
            /** The options to use when configuring the log router. */
            options: v.optional(v.record(v.string(), v.string())),
          }),
        ),
        /** When this parameter is true, the container is given elevated privileges on the host container instance (similar to the root user). */
        privileged: v.optional(v.boolean()),
        /** The user to use inside the container. */
        user: v.optional(v.string()),
        /** A list of ulimits to set in the container. */
        ulimits: v.optional(
          v.array(
            v.object({
              /** The type of the ulimit. */
              name: v.picklist(values["containerDefinitions[].ulimits[].name"]),
              /** The soft limit for the ulimit type. */
              softLimit: v.pipe(v.number(), v.integer()),
              /** The hard limit for the ulimit type. */
              hardLimit: v.pipe(v.number(), v.integer()),
            }),
          ),
        ),
        /** Linux-specific modifications that are applied to the container configuration, such as Linux kernel capabilities. */
        linuxParameters: v.optional(
          v.object({
            /** The Linux capabilities for the container that are added to or dropped from the default configuration provided by Docker. */
            capabilities: v.optional(
              v.object({
                /** The Linux capabilities for the container that have been added to the default configuration provided by Docker. */
                add: v.optional(v.array(v.string())),
                /** The Linux capabilities for the container that have been removed from the default configuration provided by Docker. */
                drop: v.optional(v.array(v.string())),
              }),
            ),
            /** Any host devices to expose to the container. */
            devices: v.optional(
              v.array(
                v.object({
                  /** The path for the device on the host container instance. */
                  hostPath: v.string(),
                  /** The path inside the container at which to expose the host device. */
                  containerPath: v.optional(v.string()),
                  /** The explicit permissions to provide to the container for the device. */
                  permissions: v.optional(
                    v.array(
                      v.picklist(
                        values[
                          "containerDefinitions[].linuxParameters.devices[].permissions"
                        ],
                      ),
                    ),
                  ),
                }),
              ),
            ),
            /** Run an init process inside the container that forwards signals and reaps processes. */
            initProcessEnabled: v.optional(v.boolean()),
            /** The container path, mount options, and size (in MiB) of the tmpfs mount. */
            tmpfs: v.optional(
              v.array(
                v.object({
                  /** The absolute file path where the tmpfs volume is to be mounted. */
                  containerPath: v.string(),
                  /** The maximum size (in MiB) of the tmpfs volume. */
                  size: v.pipe(v.number(), v.integer()),
                  /** The list of tmpfs volume mount options. */
                  mountOptions: v.optional(v.array(v.string())),
                }),
              ),
            ),
          }),
        ),
        /** The dependencies defined for container startup and shutdown. */
        dependsOn: v.optional(
          v.array(
            v.object({
              /** The name of a container. */
              containerName: v.string(),
              /** The dependency condition of the container. */
              condition: v.picklist(
                values["containerDefinitions[].dependsOn[].condition"],
              ),
            }),
          ),
        ),
        /** Time duration (in seconds) to wait before giving up on resolving dependencies for a container. */
        startTimeout: v.optional(v.pipe(v.number(), v.integer())),
        /** Time duration (in seconds) to wait before the container is forcefully killed if it doesn't exit normally on its own. */
        stopTimeout: v.optional(v.pipe(v.number(), v.integer())),
        /** A list of namespaced kernel parameters to set in the container. */
        systemControls: v.optional(
          v.array(
            v.object({
              /** The namespaced kernel parameter to set a value for. */
              namespace: v.optional(v.string()),
              /** The namespaced kernel parameter to set a value for. */
              value: v.optional(v.string()),
            }),
          ),
        ),
        /** When this parameter is true, you can deploy containerized applications that require stdin or a tty to be allocated. */
        interactive: v.optional(v.boolean()),
        /** When this parameter is true, a TTY is allocated. */
        pseudoTerminal: v.optional(v.boolean()),
        /** The restart policy for the container. */
        restartPolicy: v.optional(
          v.object({
            /** Specifies whether a restart policy is enabled for the container. */
            enabled: v.boolean(),
            /** A list of exit codes that Amazon ECS will ignore and not attempt a restart on. */
            ignoredExitCodes: v.optional(
              v.array(v.pipe(v.number(), v.integer())),
            ),
            /** A period of time (in seconds) that the container must run for before a restart can be attempted. */
            restartAttemptPeriod: v.optional(v.pipe(v.number(), v.integer())),
          }),
        ),
      }),
    ),
  },
  /** The number of CPU units used by the daemon task. */
  Cpu: {
    propertyType: "param",
    presence: "optional",
    immutable: true,
    value: v.string(),
  },
  /** The amount of memory (in MiB) used by the daemon task. */
  Memory: {
    propertyType: "param",
    presence: "optional",
    immutable: true,
    value: v.string(),
  },
  /** A list of volume definitions in JSON format that containers in your daemon task can use. */
  Volumes: {
    propertyType: "param",
    presence: "optional",
    immutable: true,
    value: v.array(
      v.object({
        /** The name of the volume. */
        name: v.optional(v.string()),
        /** The contents of the host parameter determine whether your bind mount host volume persists on the host container instance and where it's stored. */
        host: v.optional(
          v.object({
            /** When the host parameter is used, specify a sourcePath to declare the path on the host container instance that's presented to the container. */
            sourcePath: v.optional(v.string()),
          }),
        ),
        /** The log driver volume configuration. */
        logDriverVolumeConfiguration: v.optional(
          v.object({
            /** The log driver whose log files the volume contains. */
            driver: v.picklist(
              values["volumes[].logDriverVolumeConfiguration.driver"],
            ),
          }),
        ),
      }),
    ),
  },
  /**
   * The metadata that you apply to the daemon task definition to help you categorize and organize them.
   *
   * Constraint: 0 to 50 entries
   *
   * Default: `{}`.
   */
  Tags: {
    propertyType: "param",
    presence: "optional",
    default: {},
    value: v.record(v.string(), v.string()),
  },
  /** The PID namespace mode for the daemon. */
  PidMode: {
    propertyType: "param",
    presence: "optional",
    immutable: true,
    value: v.picklist(values.pidMode),
  },
  /** The IPC namespace mode for the daemon. */
  IpcMode: {
    propertyType: "param",
    presence: "optional",
    immutable: true,
    value: v.picklist(values.ipcMode),
  },
} as const;

const createRequest = (
  params: ECSDaemonTaskDefinitionCreateParams,
  containerDefinitions: ECSDaemonTaskDefinitionCreateParams["ContainerDefinitions"],
): RegisterDaemonTaskDefinitionInput => ({
  family: params.Family,
  taskRoleArn: params.TaskRoleArn,
  executionRoleArn: params.ExecutionRoleArn,
  containerDefinitions,
  cpu: params.Cpu,
  memory: params.Memory,
  volumes: params.Volumes,
  pidMode: params.PidMode,
  ipcMode: params.IpcMode,
  tags: tagList(params.Tags, "key", "value"),
});

const keyRequest = (key: ECSDaemonTaskDefinitionKey) => ({
  daemonTaskDefinition: key.DaemonTaskDefinitionArn,
});

const readParams = (
  output: NonNullable<DescribeDaemonTaskDefinitionOutput>,
) => ({});

const readOutput = async (key: ECSDaemonTaskDefinitionKey) => {
  let output: DescribeDaemonTaskDefinitionOutput | undefined;
  const ecs = ecsClient();
  try {
    output = await ecs.describeDaemonTaskDefinition(keyRequest(key));
  } catch (error) {
    const known =
      matchError(error, ecs.describeDaemonTaskDefinition) ??
      (errorMetadata(error)?.status === 404
        ? { kind: "not found" as const }
        : undefined);
    if (known?.kind !== "not found") {
      throw mapToStandardError(error, { known });
    }
  }
  if (
    !output ||
    ["DELETED"].includes(String(output.daemonTaskDefinition?.status))
  ) {
    throw new ResourceNotFoundError("ECSDaemonTaskDefinition was not found");
  }
  return output;
};

const readTags = async (target: string) => {
  const ecs = ecsClient();
  try {
    return await ecs
      .listTagsForResource({ resourceArn: target })
      .then((output) => tagsOfList(output.tags, "key", "value"));
  } catch (error) {
    const known = matchError(error, ecs.listTagsForResource);
    throw mapToStandardError(error, { known });
  }
};

const DaemonTaskDefinitionBase = ecsDaemonTaskDefinition
  .defineSchema(ecsDaemonTaskDefinitionItems)
  .defineOperations({
    create: async (params) => {
      const ecs = ecsClient();
      const { containers, scrub } = revealContainerValues(
        params.ContainerDefinitions,
      );
      try {
        const output = await ecs.registerDaemonTaskDefinition(
          createRequest(params, containers),
        );
        if (
          output == null ||
          output.daemonTaskDefinitionArn == null ||
          output.daemonTaskDefinitionArn === ""
        ) {
          throw new Error(
            "Create did not return DaemonTaskDefinitionArn. Check the provider before retrying.",
          );
        }
        return { DaemonTaskDefinitionArn: output.daemonTaskDefinitionArn };
      } catch (error) {
        const known = matchError(error);
        if (known?.kind === "already exists") throw scrub(error);
        throw scrub(mapToStandardCreateError(error, { known }));
      }
    },

    read: async (key, context) => {
      const output = await readOutput(key);
      checkState(
        "ECSDaemonTaskDefinition",
        output.daemonTaskDefinition?.status,
        { changing: [], failed: ["DELETE_IN_PROGRESS", "DELETED"] },
        context,
      );
      return {
        ...key,
        ...readParams(output),
        Tags: await readTags(key.DaemonTaskDefinitionArn),
      };
    },

    update: async (key, patch, params) => {
      const ecs = ecsClient();
      if (!("Tags" in patch)) return;
      const target = key.DaemonTaskDefinitionArn;
      const current = await readTags(target);
      try {
        await replaceTags(current, params.Tags ?? {}, {
          untag: (keys) =>
            ecs.untagResource({ resourceArn: target, tagKeys: keys }),
          tag: (tags) =>
            ecs.tagResource({
              resourceArn: target,
              tags: tagList(tags, "key", "value") ?? [],
            }),
        });
      } catch (error) {
        throw mapToStandardError(error);
      }
    },

    delete: async (key, _state, context) =>
      keepContext(context, async () => {
        if (context?.deleting) {
          const output = await readOutput(key).catch((error) => {
            if (ResourceNotFoundError.is(error)) return undefined;
            throw error;
          });
          if (!output) return;
          throw waiting(
            "the service to delete ECSDaemonTaskDefinition",
            context,
          );
        }
        const ecs = ecsClient();
        try {
          await ecs.deleteDaemonTaskDefinition(keyRequest(key));
        } catch (error) {
          const known =
            matchError(error, ecs.deleteDaemonTaskDefinition) ??
            (errorMetadata(error)?.status === 404
              ? { kind: "not found" as const }
              : undefined);
          if (known?.kind === "not found") return;
          throw mapToStandardError(error, { known });
        }
        throw waiting(
          "the service to delete ECSDaemonTaskDefinition",
          context,
          { deleting: true },
        );
      }),
  });

type BaseInstance = InstanceType<typeof DaemonTaskDefinitionBase>;

/**
 * Untested. Replacement is disabled. Registers a revision of the containers and
 * volumes that run as an ECS managed daemon.
 *
 * Follows the blueprint `aws/ecs/daemon-task-definition` at version 1.0.0.
 *
 * The config of an instance holds a hash in place of each environment variable
 * and log option that can hold a secret. See `hideContainerValues`.
 */
export class ECSDaemonTaskDefinition extends DaemonTaskDefinitionBase {
  // Set by the class from `defineOperations`, whose type leaves them abstract.
  declare type: BaseInstance["type"];
  declare provider: string;
  declare schema: BaseInstance["schema"];
  declare create: BaseInstance["create"];
  declare read: NonNullable<BaseInstance["read"]>;
  declare update: NonNullable<BaseInstance["update"]>;
  declare delete: BaseInstance["delete"];
  declare deriveParams: BaseInstance["deriveParams"];

  constructor(
    id: string,
    options: ResourceOpts<ECSDaemonTaskDefinitionCreateParams, {}>,
  ) {
    super(id, {
      ...options,
      config: hideContainerValues(id, options?.config),
    });
  }
}

export type ECSDaemonTaskDefinitionInstance = InstanceType<
  typeof ECSDaemonTaskDefinition
>;
