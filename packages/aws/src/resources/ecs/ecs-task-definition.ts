// Checking level: standard
import * as v from "valibot";
import {
  resource,
  ResourceNotFoundError,
  type ResourceOpts,
} from "@notation/resource";
import { matchError, errorMetadata } from "@notation/blueprints-core";
import type {
  RegisterTaskDefinitionInput,
  DescribeTaskDefinitionOutput,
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
import { checkFailures } from "src/resources/utils/failures";
import { replaceTags, tagList, tagsOfList } from "src/resources/utils/tags";

const values = (
  await optionalPackage(
    "ecs",
    () => import("@notation/blueprints-aws-ecs/task-definition"),
  )
).values;

export type ECSTaskDefinitionKey = {
  TaskDefinitionArn: string;
};

export type ECSTaskDefinitionCreateParams = {
  Family: string;
  TaskRoleArn?: string;
  ExecutionRoleArn?: string;
  NetworkMode?: (typeof values)["networkMode"][number];
  ContainerDefinitions: v.InferOutput<
    (typeof ecsTaskDefinitionItems)["ContainerDefinitions"]["value"]
  >;
  Volumes?: v.InferOutput<(typeof ecsTaskDefinitionItems)["Volumes"]["value"]>;
  PlacementConstraints?: v.InferOutput<
    (typeof ecsTaskDefinitionItems)["PlacementConstraints"]["value"]
  >;
  RequiresCompatibilities?: Array<
    (typeof values)["requiresCompatibilities"][number]
  >;
  Cpu?: string;
  Memory?: string;
  Tags?: Record<string, string>;
  PidMode?: (typeof values)["pidMode"][number];
  IpcMode?: (typeof values)["ipcMode"][number];
  ProxyConfiguration?: v.InferOutput<
    (typeof ecsTaskDefinitionItems)["ProxyConfiguration"]["value"]
  >;
  InferenceAccelerators?: v.InferOutput<
    (typeof ecsTaskDefinitionItems)["InferenceAccelerators"]["value"]
  >;
  EphemeralStorage?: v.InferOutput<
    (typeof ecsTaskDefinitionItems)["EphemeralStorage"]["value"]
  >;
  RuntimePlatform?: v.InferOutput<
    (typeof ecsTaskDefinitionItems)["RuntimePlatform"]["value"]
  >;
  EnableFaultInjection?: boolean;
  TrustedExecutionConfiguration?: v.InferOutput<
    (typeof ecsTaskDefinitionItems)["TrustedExecutionConfiguration"]["value"]
  >;
};

export type ECSTaskDefinitionUpdateParams = {
  Tags?: Record<string, string>;
};

export type ECSTaskDefinitionReadResult = {};

export type ECSTaskDefinitionSchema = {
  Key: ECSTaskDefinitionKey;
  CreateParams: ECSTaskDefinitionCreateParams;
  UpdateParams: ECSTaskDefinitionUpdateParams;
  ReadResult: ECSTaskDefinitionReadResult;
};

const ecsTaskDefinition = resource<ECSTaskDefinitionSchema>({
  type: "aws/ecs/ECSTaskDefinition",
  provider: "@notation/aws/resources/ecs",
  deletes: false,
});

const ecsTaskDefinitionItems = {
  /** The full Amazon Resource Name (ARN) of the task definition. */
  TaskDefinitionArn: {
    propertyType: "computed",
    presence: "required",
    primaryKey: true,
    value: v.string(),
  },
  /** You must specify a family for a task definition. */
  Family: {
    propertyType: "param",
    presence: "required",
    immutable: true,
    value: v.string(),
  },
  /** The short name or full Amazon Resource Name (ARN) of the IAM role that containers in this task can assume. */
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
  /** The Docker networking mode to use for the containers in the task. */
  NetworkMode: {
    propertyType: "param",
    presence: "optional",
    immutable: true,
    value: v.picklist(values.networkMode),
  },
  /** A list of container definitions in JSON format that describe the different containers that make up your task. */
  ContainerDefinitions: {
    propertyType: "param",
    presence: "required",
    immutable: true,
    value: v.array(
      v.object({
        /** The name of a container. */
        name: v.optional(v.string()),
        /** The image used to start a container. */
        image: v.optional(v.string()),
        /** The private repository authentication credentials to use. */
        repositoryCredentials: v.optional(
          v.object({
            /** The Amazon Resource Name (ARN) of the secret containing the private repository credentials. */
            credentialsParameter: v.string(),
          }),
        ),
        /** The number of cpu units reserved for the container. */
        cpu: v.optional(v.pipe(v.number(), v.integer())),
        /** The amount (in MiB) of memory to present to the container. */
        memory: v.optional(v.pipe(v.number(), v.integer())),
        /** The soft limit (in MiB) of memory to reserve for the container. */
        memoryReservation: v.optional(v.pipe(v.number(), v.integer())),
        /** The links parameter allows containers to communicate with each other without the need for port mappings. */
        links: v.optional(v.array(v.string())),
        /** The list of port mappings for the container. */
        portMappings: v.optional(
          v.array(
            v.object({
              /** The port number on the container that's bound to the user-specified or automatically assigned host port. */
              containerPort: v.optional(v.pipe(v.number(), v.integer())),
              /** The port number on the container instance to reserve for your container. */
              hostPort: v.optional(v.pipe(v.number(), v.integer())),
              /** The protocol that's used for the port mapping. */
              protocol: v.optional(
                v.picklist(
                  values["containerDefinitions[].portMappings[].protocol"],
                ),
              ),
              /** The name that's used for the port mapping. */
              name: v.optional(v.string()),
              /** The application protocol that's used for the port mapping. */
              appProtocol: v.optional(
                v.picklist(
                  values["containerDefinitions[].portMappings[].appProtocol"],
                ),
              ),
              /** The port number range on the container that's bound to the dynamically mapped host port range. */
              containerPortRange: v.optional(v.string()),
            }),
          ),
        ),
        /** If the essential parameter of a container is marked as true, and that container fails or stops for any reason, all other containers that are part of the task are stopped. */
        essential: v.optional(v.boolean()),
        /** The restart policy for a container. */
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
        /** Early versions of the Amazon ECS container agent don't properly handle entryPoint parameters. */
        entryPoint: v.optional(v.array(v.string())),
        /** The command that's passed to the container. */
        command: v.optional(v.array(v.string())),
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
        /** Data volumes to mount from another container. */
        volumesFrom: v.optional(
          v.array(
            v.object({
              /** The name of another container within the same task definition to mount volumes from. */
              sourceContainer: v.optional(v.string()),
              /** If this value is true, the container has read-only access to the volume. */
              readOnly: v.optional(v.boolean()),
            }),
          ),
        ),
        /** Linux-specific modifications that are applied to the default Docker container configuration, such as Linux kernel capabilities. */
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
            /** The value for the size (in MiB) of the /dev/shm volume. */
            sharedMemorySize: v.optional(v.pipe(v.number(), v.integer())),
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
            /** The total amount of swap memory (in MiB) a container can use. */
            maxSwap: v.optional(v.pipe(v.number(), v.integer())),
            /** This allows you to tune a container's memory swappiness behavior. */
            swappiness: v.optional(v.pipe(v.number(), v.integer())),
          }),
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
        /** Specifies whether Amazon ECS will resolve the container image tag provided in the container definition to an image digest. */
        versionConsistency: v.optional(
          v.picklist(values["containerDefinitions[].versionConsistency"]),
        ),
        /** The hostname to use for your container. */
        hostname: v.optional(v.string()),
        /** The user to use inside the container. */
        user: v.optional(v.string()),
        /** The working directory to run commands inside the container in. */
        workingDirectory: v.optional(v.string()),
        /** When this parameter is true, networking is off within the container. */
        disableNetworking: v.optional(v.boolean()),
        /** When this parameter is true, the container is given elevated privileges on the host container instance (similar to the root user). */
        privileged: v.optional(v.boolean()),
        /** When this parameter is true, the container is given read-only access to its root file system. */
        readonlyRootFilesystem: v.optional(v.boolean()),
        /** A list of DNS servers that are presented to the container. */
        dnsServers: v.optional(v.array(v.string())),
        /** A list of DNS search domains that are presented to the container. */
        dnsSearchDomains: v.optional(v.array(v.string())),
        /** A list of hostnames and IP address mappings to append to the /etc/hosts file on the container. */
        extraHosts: v.optional(
          v.array(
            v.object({
              /** The hostname to use in the /etc/hosts entry. */
              hostname: v.string(),
              /** The IP address to use in the /etc/hosts entry. */
              ipAddress: v.string(),
            }),
          ),
        ),
        /** A list of strings to provide custom configuration for multiple security systems. */
        dockerSecurityOptions: v.optional(v.array(v.string())),
        /** When this parameter is true, you can deploy containerized applications that require stdin or a tty to be allocated. */
        interactive: v.optional(v.boolean()),
        /** When this parameter is true, a TTY is allocated. */
        pseudoTerminal: v.optional(v.boolean()),
        /** A key/value map of labels to add to the container. */
        dockerLabels: v.optional(v.record(v.string(), v.string())),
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
        /** The type and amount of a resource to assign to a container. */
        resourceRequirements: v.optional(
          v.array(
            v.object({
              /** The value for the specified resource type. */
              value: v.optional(v.string()),
              /** The type of resource to assign to a container. */
              type: v.picklist(
                values["containerDefinitions[].resourceRequirements[].type"],
              ),
              /** The strategy that the container uses to share a GPU with other containers. */
              sharingStrategy: v.optional(
                v.strictObject({
                  /** Shares a GPU between containers by using NVIDIA Multi-Process Service (MPS). */
                  nvidiaMps: v.object({
                    /**
                     * The amount of GPU memory, in MiB, to allocate to the container.
                     *
                     * Constraint: at least 1
                     */
                    memory: v.pipe(v.number(), v.integer()),
                    /**
                     * The maximum percentage of the GPU's compute capacity that the container can use.
                     *
                     * Constraint: 1 to 100
                     */
                    maxComputePercent: v.optional(
                      v.pipe(v.number(), v.integer()),
                    ),
                  }),
                }),
              ),
            }),
          ),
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
        /** A list of ARNs in SSM or Amazon S3 to a credential spec (CredSpec) file that configures the container for Active Directory authentication. */
        credentialSpecs: v.optional(v.array(v.string())),
      }),
    ),
  },
  /** A list of volume definitions in JSON format that containers in your task might use. */
  Volumes: {
    propertyType: "param",
    presence: "optional",
    immutable: true,
    value: v.array(
      v.object({
        /** The name of the volume. */
        name: v.optional(v.string()),
        /** This parameter is specified when you use bind mount host volumes. */
        host: v.optional(
          v.object({
            /** When the host parameter is used, specify a sourcePath to declare the path on the host container instance that's presented to the container. */
            sourcePath: v.optional(v.string()),
          }),
        ),
        /** This parameter is specified when you use Docker volumes. */
        dockerVolumeConfiguration: v.optional(
          v.pipe(
            v.any(),
            v.check(
              (value) => value?.["driverOpts"] === undefined,
              "This resource doesn't support driverOpts",
            ),
            v.object({
              /** The scope for the Docker volume that determines its lifecycle. */
              scope: v.optional(
                v.picklist(values["volumes[].dockerVolumeConfiguration.scope"]),
              ),
              /** If this value is true, the Docker volume is created if it doesn't already exist. */
              autoprovision: v.optional(v.boolean()),
              /** The Docker volume driver to use. */
              driver: v.optional(v.string()),
              /** Custom metadata to add to your Docker volume. */
              labels: v.optional(v.record(v.string(), v.string())),
            }),
          ),
        ),
        /** This parameter is specified when you use an Amazon Elastic File System file system for task storage. */
        efsVolumeConfiguration: v.optional(
          v.object({
            /** The Amazon EFS file system ID to use. */
            fileSystemId: v.string(),
            /** The directory within the Amazon EFS file system to mount as the root directory inside the host. */
            rootDirectory: v.optional(v.string()),
            /** Determines whether to use encryption for Amazon EFS data in transit between the Amazon ECS host and the Amazon EFS server. */
            transitEncryption: v.optional(
              v.picklist(
                values["volumes[].efsVolumeConfiguration.transitEncryption"],
              ),
            ),
            /** The port to use when sending encrypted data between the Amazon ECS host and the Amazon EFS server. */
            transitEncryptionPort: v.optional(v.pipe(v.number(), v.integer())),
            /** The authorization configuration details for the Amazon EFS file system. */
            authorizationConfig: v.optional(
              v.object({
                /** The Amazon EFS access point ID to use. */
                accessPointId: v.optional(v.string()),
                /** Determines whether to use the Amazon ECS task role defined in a task definition when mounting the Amazon EFS file system. */
                iam: v.optional(
                  v.picklist(
                    values[
                      "volumes[].efsVolumeConfiguration.authorizationConfig.iam"
                    ],
                  ),
                ),
              }),
            ),
          }),
        ),
        /** This parameter is specified when you use an Amazon S3 Files file system for task storage. */
        s3filesVolumeConfiguration: v.optional(
          v.object({
            /** The full ARN of the S3 Files file system to mount. */
            fileSystemArn: v.string(),
            /** The directory within the Amazon S3 Files file system to mount as the root directory. */
            rootDirectory: v.optional(v.string()),
            /** The port to use for sending encrypted data between the ECS host and the S3 Files file system. */
            transitEncryptionPort: v.optional(v.pipe(v.number(), v.integer())),
            /** The full ARN of the S3 Files access point to use. */
            accessPointArn: v.optional(v.string()),
          }),
        ),
        /** This parameter is specified when you use Amazon FSx for Windows File Server file system for task storage. */
        fsxWindowsFileServerVolumeConfiguration: v.optional(
          v.object({
            /** The Amazon FSx for Windows File Server file system ID to use. */
            fileSystemId: v.string(),
            /** The directory within the Amazon FSx for Windows File Server file system to mount as the root directory inside the host. */
            rootDirectory: v.string(),
            /** The authorization configuration details for the Amazon FSx for Windows File Server file system. */
            authorizationConfig: v.object({
              /** The authorization credential option to use. */
              credentialsParameter: v.string(),
              /** A fully qualified domain name hosted by an Directory Service Managed Microsoft AD (Active Directory) or self-hosted AD on Amazon EC2. */
              domain: v.string(),
            }),
          }),
        ),
        /** Indicates whether the volume should be configured at launch time. */
        configuredAtLaunch: v.optional(v.boolean()),
      }),
    ),
  },
  /** An array of placement constraint objects to use for the task. */
  PlacementConstraints: {
    propertyType: "param",
    presence: "optional",
    immutable: true,
    value: v.array(
      v.object({
        /** The type of constraint. */
        type: v.optional(v.picklist(values["placementConstraints[].type"])),
        /** A cluster query language expression to apply to the constraint. */
        expression: v.optional(v.string()),
      }),
    ),
  },
  /** The task launch type that Amazon ECS validates the task definition against. */
  RequiresCompatibilities: {
    propertyType: "param",
    presence: "optional",
    immutable: true,
    value: v.array(v.picklist(values.requiresCompatibilities)),
  },
  /** The number of CPU units used by the task. */
  Cpu: {
    propertyType: "param",
    presence: "optional",
    immutable: true,
    value: v.string(),
  },
  /** The amount of memory (in MiB) used by the task. */
  Memory: {
    propertyType: "param",
    presence: "optional",
    immutable: true,
    value: v.string(),
  },
  /**
   * The metadata that you apply to the task definition to help you categorize and organize them.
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
  /** The process namespace to use for the containers in the task. */
  PidMode: {
    propertyType: "param",
    presence: "optional",
    immutable: true,
    value: v.picklist(values.pidMode),
  },
  /** The IPC resource namespace to use for the containers in the task. */
  IpcMode: {
    propertyType: "param",
    presence: "optional",
    immutable: true,
    value: v.picklist(values.ipcMode),
  },
  /** The configuration details for the App Mesh proxy. */
  ProxyConfiguration: {
    propertyType: "param",
    presence: "optional",
    immutable: true,
    value: v.object({
      /** The proxy type. */
      type: v.optional(v.picklist(values["proxyConfiguration.type"])),
      /** The name of the container that will serve as the App Mesh proxy. */
      containerName: v.string(),
      /** The set of network configuration parameters to provide the Container Network Interface (CNI) plugin, specified as key-value pairs. */
      properties: v.optional(
        v.array(
          v.object({
            /** The name of the key-value pair. */
            name: v.optional(v.string()),
            /** The value of the key-value pair. */
            value: v.optional(v.string()),
          }),
        ),
      ),
    }),
  },
  /** The Elastic Inference accelerators to use for the containers in the task. */
  InferenceAccelerators: {
    propertyType: "param",
    presence: "optional",
    immutable: true,
    value: v.array(
      v.object({
        /** The Elastic Inference accelerator device name. */
        deviceName: v.string(),
        /** The Elastic Inference accelerator type to use. */
        deviceType: v.string(),
      }),
    ),
  },
  /** The amount of ephemeral storage to allocate for the task. */
  EphemeralStorage: {
    propertyType: "param",
    presence: "optional",
    immutable: true,
    value: v.object({
      /** The total amount, in GiB, of ephemeral storage to set for the task. */
      sizeInGiB: v.pipe(v.number(), v.integer()),
    }),
  },
  /** The operating system that your tasks definitions run on. */
  RuntimePlatform: {
    propertyType: "param",
    presence: "optional",
    immutable: true,
    value: v.object({
      /** The CPU architecture. */
      cpuArchitecture: v.optional(
        v.picklist(values["runtimePlatform.cpuArchitecture"]),
      ),
      /** The operating system. */
      operatingSystemFamily: v.optional(
        v.picklist(values["runtimePlatform.operatingSystemFamily"]),
      ),
    }),
  },
  /** Enables fault injection when you register your task definition and allows for fault injection requests to be accepted from the task's containers. */
  EnableFaultInjection: {
    propertyType: "param",
    presence: "optional",
    immutable: true,
    value: v.boolean(),
  },
  /** The trusted execution configuration for tasks that use this task definition, including the isolation mode and, if configured, an attestation policy. */
  TrustedExecutionConfiguration: {
    propertyType: "param",
    presence: "optional",
    immutable: true,
    value: v.object({
      /** The isolation mode for tasks that use this task definition. */
      isolationMode: v.picklist(
        values["trustedExecutionConfiguration.isolationMode"],
      ),
      /** The base64-encoded attestation policy envelope for the task. */
      attestationPolicy: v.optional(v.string()),
    }),
  },
} as const;

const createRequest = (
  params: ECSTaskDefinitionCreateParams,
  containerDefinitions: ECSTaskDefinitionCreateParams["ContainerDefinitions"],
): RegisterTaskDefinitionInput => ({
  family: params.Family,
  taskRoleArn: params.TaskRoleArn,
  executionRoleArn: params.ExecutionRoleArn,
  networkMode: params.NetworkMode,
  containerDefinitions,
  volumes: params.Volumes,
  placementConstraints: params.PlacementConstraints,
  requiresCompatibilities: params.RequiresCompatibilities,
  cpu: params.Cpu,
  memory: params.Memory,
  pidMode: params.PidMode,
  ipcMode: params.IpcMode,
  proxyConfiguration: params.ProxyConfiguration,
  inferenceAccelerators: params.InferenceAccelerators,
  ephemeralStorage: params.EphemeralStorage,
  runtimePlatform: params.RuntimePlatform,
  enableFaultInjection: params.EnableFaultInjection,
  trustedExecutionConfiguration: params.TrustedExecutionConfiguration,
  tags: tagList(params.Tags, "key", "value"),
});

const readRequest = (key: ECSTaskDefinitionKey) => ({
  taskDefinition: key.TaskDefinitionArn,
  include: ["TAGS" as const],
});

const deleteRequest = (key: ECSTaskDefinitionKey) => ({
  taskDefinitions: [key.TaskDefinitionArn],
});

const readParams = (output: NonNullable<DescribeTaskDefinitionOutput>) => ({});

const readOutput = async (key: ECSTaskDefinitionKey) => {
  let output: DescribeTaskDefinitionOutput | undefined;
  const ecs = ecsClient();
  try {
    output = await ecs.describeTaskDefinition(readRequest(key));
  } catch (error) {
    const known =
      matchError(error, ecs.describeTaskDefinition) ??
      (errorMetadata(error)?.status === 404
        ? { kind: "not found" as const }
        : undefined);
    if (known?.kind !== "not found") {
      throw mapToStandardError(error, { known });
    }
  }
  if (
    !output ||
    ["DELETE_IN_PROGRESS"].includes(String(output.taskDefinition?.status))
  ) {
    throw new ResourceNotFoundError("ECSTaskDefinition was not found");
  }
  return output;
};

const TaskDefinitionBase = ecsTaskDefinition
  .defineSchema(ecsTaskDefinitionItems)
  .defineOperations({
    create: async (params) => {
      const ecs = ecsClient();
      const { containers, scrub } = revealContainerValues(
        params.ContainerDefinitions,
      );
      try {
        const output = await ecs.registerTaskDefinition(
          createRequest(params, containers),
        );
        if (
          output == null ||
          output.taskDefinition.taskDefinitionArn == null ||
          output.taskDefinition.taskDefinitionArn === ""
        ) {
          throw new Error(
            "Create did not return TaskDefinitionArn. Check the provider before retrying.",
          );
        }
        return { TaskDefinitionArn: output.taskDefinition.taskDefinitionArn };
      } catch (error) {
        const known = matchError(error);
        if (known?.kind === "already exists") throw scrub(error);
        throw scrub(mapToStandardCreateError(error, { known }));
      }
    },

    read: async (key) => {
      const output = await readOutput(key);
      return {
        ...key,
        ...readParams(output),
        Tags: tagsOfList(output.tags, "key", "value"),
      };
    },

    update: async (key, patch, params) => {
      const ecs = ecsClient();
      if (!("Tags" in patch)) return;
      const output = await readOutput(key);
      const target = key.TaskDefinitionArn;
      const current = tagsOfList(output.tags, "key", "value");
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

    delete: async (key) => {
      const ecs = ecsClient();
      const current = await readOutput(key).catch((error) => {
        if (ResourceNotFoundError.is(error)) return undefined;
        throw error;
      });
      if (!current) return;
      const needed = ["ACTIVE"].includes(
        String(current.taskDefinition?.status),
      );
      if (needed) {
        try {
          await ecs.deregisterTaskDefinition({
            taskDefinition: key.TaskDefinitionArn,
          });
        } catch (error) {
          const known =
            matchError(error, ecs.deregisterTaskDefinition) ??
            (errorMetadata(error)?.status === 404
              ? { kind: "not found" as const }
              : undefined);
          if (known?.kind !== "not found")
            throw mapToStandardError(error, { known });
        }
      }
      try {
        const output = await ecs.deleteTaskDefinitions(deleteRequest(key));
        try {
          checkFailures("DeleteTaskDefinitions", output.failures);
        } catch (error) {
          await readOutput(key);
          throw error;
        }
      } catch (error) {
        const known =
          matchError(error, ecs.deleteTaskDefinitions) ??
          (errorMetadata(error)?.status === 404
            ? { kind: "not found" as const }
            : undefined);
        if (ResourceNotFoundError.is(error)) return;
        if (known?.kind === "not found") return;
        throw mapToStandardError(error, { known });
      }
    },
  });

type BaseInstance = InstanceType<typeof TaskDefinitionBase>;

/**
 * Registers a revision of the containers, resources and roles for an ECS task.
 *
 * Follows the blueprint `aws/ecs/task-definition` at version 1.0.0.
 *
 * The config of an instance holds a hash in place of each environment variable
 * and log option that can hold a secret. See `hideContainerValues`.
 */
export class ECSTaskDefinition extends TaskDefinitionBase {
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
    options: ResourceOpts<ECSTaskDefinitionCreateParams, {}>,
  ) {
    super(id, {
      ...options,
      config: hideContainerValues(id, options?.config),
    });
  }
}

export type ECSTaskDefinitionInstance = InstanceType<typeof ECSTaskDefinition>;
