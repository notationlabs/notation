import * as v from "valibot";
import { text, wholeNumber } from "src/resources/batch/shared";
import { optionalPackage } from "src/resources/utils/optional-package";

const values = (
  await optionalPackage(
    "batch",
    () => import("@notation/blueprints-aws-batch/job-definition"),
  )
).values;

export const jobDefinitionTypes = values.type;
export const platformCapabilities = values.platformCapabilities;

/**
 * A member that can hold a secret. The state would store it as plain text, so
 * deploy refuses it.
 */
const refused = (advice: string) =>
  v.optional(
    v.never(
      `Not supported, because the state would store a secret in it as plain text. ${advice}`,
    ),
  );

const environment = refused(
  "Use `secrets`, which refers to a secret or a parameter, or set the variable when you submit the job.",
);

const secrets = v.array(v.strictObject({ name: text, valueFrom: text }));

const enabled = v.picklist(["ENABLED", "DISABLED"]);

const linuxParameters = v.strictObject({
  devices: v.optional(
    v.array(
      v.strictObject({
        hostPath: text,
        containerPath: v.optional(text),
        permissions: v.optional(
          v.array(v.picklist(["READ", "WRITE", "MKNOD"])),
        ),
      }),
    ),
  ),
  initProcessEnabled: v.optional(v.boolean()),
  sharedMemorySize: v.optional(wholeNumber(0)),
  tmpfs: v.optional(
    v.array(
      v.strictObject({
        containerPath: text,
        size: wholeNumber(1),
        mountOptions: v.optional(v.array(text)),
      }),
    ),
  ),
  maxSwap: v.optional(wholeNumber(0)),
  swappiness: v.optional(wholeNumber(0, 100)),
});

const logConfiguration = v.strictObject({
  logDriver: v.picklist(
    values["containerProperties.logConfiguration.logDriver"],
  ),
  options: v.optional(
    v.record(
      v.pipe(
        v.string(),
        v.regex(
          /^(awslogs-[a-z-]+|mode|max-buffer-size)$/,
          "Expected an option of the awslogs driver, because the state would store a secret in another option as plain text. Use secretOptions instead.",
        ),
      ),
      v.string(),
    ),
  ),
  secretOptions: v.optional(secrets),
});

const volumes = v.array(
  v.strictObject({
    name: v.optional(text),
    host: v.optional(v.strictObject({ sourcePath: v.optional(text) })),
    efsVolumeConfiguration: v.optional(
      v.strictObject({
        fileSystemId: text,
        rootDirectory: v.optional(text),
        transitEncryption: v.optional(enabled),
        transitEncryptionPort: v.optional(wholeNumber(0, 65535)),
        authorizationConfig: v.optional(
          v.strictObject({
            accessPointId: v.optional(text),
            iam: v.optional(enabled),
          }),
        ),
      }),
    ),
    s3filesVolumeConfiguration: v.optional(
      v.strictObject({
        fileSystemArn: text,
        rootDirectory: v.optional(text),
        transitEncryptionPort: v.optional(wholeNumber(0, 65535)),
        accessPointArn: v.optional(text),
      }),
    ),
  }),
);

/** What a container of a single-container job and of an ECS task share. */
const container = {
  command: v.optional(v.array(v.string())),
  environment,
  linuxParameters: v.optional(linuxParameters),
  logConfiguration: v.optional(logConfiguration),
  mountPoints: v.optional(
    v.array(
      v.strictObject({
        containerPath: v.optional(text),
        readOnly: v.optional(v.boolean()),
        sourceVolume: v.optional(text),
      }),
    ),
  ),
  privileged: v.optional(v.boolean()),
  readonlyRootFilesystem: v.optional(v.boolean()),
  repositoryCredentials: v.optional(
    v.strictObject({ credentialsParameter: text }),
  ),
  resourceRequirements: v.optional(
    v.array(
      v.strictObject({
        type: v.picklist(["GPU", "VCPU", "MEMORY"]),
        value: text,
      }),
    ),
  ),
  secrets: v.optional(secrets),
  ulimits: v.optional(
    v.array(
      v.strictObject({
        name: text,
        softLimit: v.pipe(v.number(), v.integer()),
        hardLimit: v.pipe(v.number(), v.integer()),
      }),
    ),
  ),
  user: v.optional(text),
};

/** What a single-container job and an ECS task share. */
const task = {
  executionRoleArn: v.optional(text),
  volumes: v.optional(volumes),
  networkConfiguration: v.optional(
    v.strictObject({ assignPublicIp: v.optional(enabled) }),
  ),
  ephemeralStorage: v.optional(v.strictObject({ sizeInGiB: wholeNumber(1) })),
  runtimePlatform: v.optional(
    v.strictObject({
      operatingSystemFamily: v.optional(text),
      cpuArchitecture: v.optional(text),
    }),
  ),
  enableExecuteCommand: v.optional(v.boolean()),
};

export const containerProperties = v.strictObject({
  ...container,
  ...task,
  image: v.optional(text),
  instanceType: v.optional(text),
  jobRoleArn: v.optional(text),
  fargatePlatformConfiguration: v.optional(
    v.strictObject({ platformVersion: v.optional(text) }),
  ),
});

export const ecsProperties = v.strictObject({
  taskProperties: v.pipe(
    v.array(
      v.strictObject({
        ...task,
        containers: v.pipe(
          v.array(
            v.strictObject({
              ...container,
              image: text,
              name: v.optional(text),
              essential: v.optional(v.boolean()),
              dependsOn: v.optional(
                v.array(
                  v.strictObject({
                    containerName: v.optional(text),
                    condition: v.optional(text),
                  }),
                ),
              ),
              firelensConfiguration: v.optional(
                v.strictObject({
                  type: v.picklist(["fluentd", "fluentbit"]),
                  options: refused("Put them in the image of the log router."),
                }),
              ),
              startTimeout: v.optional(wholeNumber(0)),
              stopTimeout: v.optional(wholeNumber(0)),
            }),
          ),
          v.minLength(1),
        ),
        platformVersion: v.optional(text),
        ipcMode: v.optional(text),
        pidMode: v.optional(text),
        networkMode: v.optional(text),
        taskRoleArn: v.optional(text),
      }),
    ),
    v.minLength(1),
  ),
});

const seccompProfile = v.strictObject({
  type: v.picklist(["RuntimeDefault", "Localhost", "Unconfined"]),
  localhostProfile: v.optional(v.pipe(text, v.maxLength(4095))),
});

const capabilities = v.optional(
  v.pipe(v.array(v.pipe(text, v.maxLength(128))), v.maxLength(64)),
);

const textMap = v.optional(v.record(v.string(), v.string()));

const kubernetesContainer = v.strictObject({
  name: v.optional(text),
  image: text,
  imagePullPolicy: v.optional(text),
  command: v.optional(v.array(v.string())),
  args: v.optional(v.array(v.string())),
  env: refused("Mount a Kubernetes secret with a volume instead."),
  resources: v.optional(v.strictObject({ limits: textMap, requests: textMap })),
  volumeMounts: v.optional(
    v.array(
      v.strictObject({
        name: v.optional(text),
        mountPath: v.optional(text),
        subPath: v.optional(text),
        readOnly: v.optional(v.boolean()),
      }),
    ),
  ),
  securityContext: v.optional(
    v.strictObject({
      runAsUser: v.optional(wholeNumber(0)),
      runAsGroup: v.optional(wholeNumber(0)),
      privileged: v.optional(v.boolean()),
      allowPrivilegeEscalation: v.optional(v.boolean()),
      readOnlyRootFilesystem: v.optional(v.boolean()),
      runAsNonRoot: v.optional(v.boolean()),
      capabilities: v.optional(
        v.strictObject({ add: capabilities, drop: capabilities }),
      ),
      seccompProfile: v.optional(seccompProfile),
    }),
  ),
});

export const eksProperties = v.strictObject({
  podProperties: v.strictObject({
    serviceAccountName: v.optional(text),
    hostNetwork: v.optional(v.boolean()),
    dnsPolicy: v.optional(
      v.picklist(["Default", "ClusterFirst", "ClusterFirstWithHostNet"]),
    ),
    imagePullSecrets: v.optional(v.array(v.strictObject({ name: text }))),
    containers: v.pipe(v.array(kubernetesContainer), v.minLength(1)),
    initContainers: v.optional(v.array(kubernetesContainer)),
    volumes: v.optional(
      v.array(
        v.strictObject({
          name: text,
          hostPath: v.optional(v.strictObject({ path: v.optional(text) })),
          emptyDir: v.optional(
            v.strictObject({
              medium: v.optional(v.string()),
              sizeLimit: v.optional(v.pipe(text, v.maxLength(256))),
            }),
          ),
          secret: v.optional(
            v.strictObject({
              secretName: text,
              optional: v.optional(v.boolean()),
            }),
          ),
          persistentVolumeClaim: v.optional(
            v.strictObject({
              claimName: text,
              readOnly: v.optional(v.boolean()),
            }),
          ),
        }),
      ),
    ),
    metadata: v.optional(
      v.strictObject({
        labels: textMap,
        annotations: textMap,
        namespace: v.optional(text),
      }),
    ),
    shareProcessNamespace: v.optional(v.boolean()),
    securityContext: v.optional(
      v.strictObject({
        runAsUser: v.optional(wholeNumber(0)),
        runAsGroup: v.optional(wholeNumber(0)),
        runAsNonRoot: v.optional(v.boolean()),
        seccompProfile: v.optional(seccompProfile),
        fsGroup: v.optional(wholeNumber(0)),
      }),
    ),
  }),
});

export const consumableResourceProperties = v.strictObject({
  consumableResourceList: v.array(
    v.strictObject({
      consumableResource: text,
      quantity: v.optional(wholeNumber(0)),
    }),
  ),
});

export const nodeProperties = v.strictObject({
  numNodes: wholeNumber(1),
  mainNode: wholeNumber(0),
  nodeRangeProperties: v.pipe(
    v.array(
      v.strictObject({
        targetNodes: text,
        container: v.optional(containerProperties),
        ecsProperties: v.optional(ecsProperties),
        eksProperties: v.optional(eksProperties),
        instanceTypes: v.optional(v.array(text)),
      }),
    ),
    v.minLength(1),
  ),
});

export const retryStrategy = v.strictObject({
  attempts: v.optional(wholeNumber(1, 10)),
  evaluateOnExit: v.optional(
    v.pipe(
      v.array(
        v.strictObject({
          onStatusReason: v.optional(text),
          onReason: v.optional(text),
          onExitCode: v.optional(text),
          action: v.picklist(["RETRY", "EXIT"]),
        }),
      ),
      v.maxLength(5),
    ),
  ),
});

export const timeout = v.strictObject({
  attemptDurationSeconds: wholeNumber(60),
});
