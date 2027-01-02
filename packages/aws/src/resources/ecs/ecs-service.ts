// Checking level: standard
import * as v from "valibot";
import {
  resource,
  ResourceNotFoundError,
  isUnknownAfterApply,
} from "@notation/resource";
import { matchError } from "@notation/blueprints-core";
import type {
  CreateServiceInput,
  UpdateServiceInput,
  DescribeServicesOutput,
} from "@notation/blueprints-aws-ecs";
import { optionalPackage } from "src/resources/utils/optional-package";
import {
  mapToStandardCreateError,
  mapToStandardError,
} from "src/resources/utils/errors";
import { ecsClient } from "src/resources/ecs/client";
import { keepContext, waiting } from "src/resources/utils/wait";
import { findEntry } from "src/resources/utils/find-entry";
import { replaceTags, tagList, tagsOfList } from "src/resources/utils/tags";
import {
  explainUnsetSettings,
  unsetSettings,
} from "src/resources/utils/unset-settings";

const values = (
  await optionalPackage(
    "ecs",
    () => import("@notation/blueprints-aws-ecs/service"),
  )
).values;

export type ECSServiceKey = {
  ClusterArn: string;
  ServiceArn: string;
};

export type ECSServiceCreateParams = {
  ClusterArn: string;
  ServiceName: string;
  AvailabilityZoneRebalancing?: (typeof values)["availabilityZoneRebalancing"][number];
  Role?: string;
  DeploymentConfiguration?: v.InferOutput<
    (typeof ecsServiceItems)["DeploymentConfiguration"]["value"]
  >;
  PlacementConstraints?: v.InferOutput<
    (typeof ecsServiceItems)["PlacementConstraints"]["value"]
  >;
  PlacementStrategy?: v.InferOutput<
    (typeof ecsServiceItems)["PlacementStrategy"]["value"]
  >;
  HealthCheckGracePeriodSeconds?: number;
  SchedulingStrategy?: (typeof values)["schedulingStrategy"][number];
  DeploymentController?: v.InferOutput<
    (typeof ecsServiceItems)["DeploymentController"]["value"]
  >;
  EnableECSManagedTags?: boolean;
  PropagateTags?: (typeof values)["propagateTags"][number];
  EnableExecuteCommand?: boolean;
  TaskDefinition?: string;
  LoadBalancers?: v.InferOutput<
    (typeof ecsServiceItems)["LoadBalancers"]["value"]
  >;
  ServiceRegistries?: v.InferOutput<
    (typeof ecsServiceItems)["ServiceRegistries"]["value"]
  >;
  DesiredCount?: number;
  LaunchType?: (typeof values)["launchType"][number];
  CapacityProviderStrategy?: v.InferOutput<
    (typeof ecsServiceItems)["CapacityProviderStrategy"]["value"]
  >;
  PlatformVersion?: string;
  NetworkConfiguration?: v.InferOutput<
    (typeof ecsServiceItems)["NetworkConfiguration"]["value"]
  >;
  ServiceConnectConfiguration?: v.InferOutput<
    (typeof ecsServiceItems)["ServiceConnectConfiguration"]["value"]
  >;
  VolumeConfigurations?: v.InferOutput<
    (typeof ecsServiceItems)["VolumeConfigurations"]["value"]
  >;
  VpcLatticeConfigurations?: v.InferOutput<
    (typeof ecsServiceItems)["VpcLatticeConfigurations"]["value"]
  >;
  Monitoring?: v.InferOutput<(typeof ecsServiceItems)["Monitoring"]["value"]>;
  Tags?: Record<string, string>;
};

export type ECSServiceUpdateParams = Omit<
  ECSServiceCreateParams,
  "ClusterArn" | "ServiceName" | "Role" | "SchedulingStrategy" | "LaunchType"
>;

export type ECSServiceReadResult = {};

export type ECSServiceSchema = {
  Key: ECSServiceKey;
  CreateParams: ECSServiceCreateParams;
  UpdateParams: ECSServiceUpdateParams;
  ReadResult: ECSServiceReadResult;
};

const ecsService = resource<ECSServiceSchema>({
  type: "aws/ecs/ECSService",
  provider: "@notation/aws/resources/ecs",
  deletes: "running tasks, their local data and their EBS volumes",
});

const integer = v.pipe(v.number(), v.integer());

/**
 * The params that an update can change but not remove. ECS keeps the last
 * value, or it isn't known what ECS does.
 */
const kept = {
  AvailabilityZoneRebalancing:
    "ECS keeps the last value of AvailabilityZoneRebalancing. Set it to ENABLED or DISABLED instead.",
  DeploymentConfiguration:
    "ECS keeps the last DeploymentConfiguration. Set its members to the values that you want instead.",
  PlacementStrategy:
    "It isn't known how ECS removes a placement strategy. Set PlacementStrategy to another strategy, such as random.",
  DeploymentController:
    "ECS keeps the last DeploymentController. Set its type to ECS for the default.",
  TaskDefinition:
    "A service keeps its last task definition. Set TaskDefinition to another revision instead.",
  DesiredCount:
    "ECS keeps the last DesiredCount. Set it to the number of tasks that you want instead.",
  CapacityProviderStrategy:
    "It isn't known what ECS does with a service that loses its CapacityProviderStrategy. Set another strategy instead.",
  PlatformVersion:
    "ECS keeps the last PlatformVersion. Set it to LATEST for the default.",
  NetworkConfiguration:
    "ECS keeps the last NetworkConfiguration. Set its members to the values that you want instead.",
  ServiceConnectConfiguration:
    "ECS keeps the last ServiceConnectConfiguration. Set enabled to false instead.",
  VolumeConfigurations:
    "It isn't known how ECS removes the last of the VolumeConfigurations. Create a service with another name, and then remove this one.",
  VpcLatticeConfigurations:
    "It isn't known how ECS removes the last of the VpcLatticeConfigurations. Create a service with another name, and then remove this one.",
  Monitoring:
    "It isn't known how ECS removes Monitoring. Set resolutionSeconds to 60 for the default.",
} satisfies Partial<Record<keyof ECSServiceUpdateParams, string>>;

const keptNames = Object.keys(kept) as (keyof typeof kept)[];

/** The params that `updateRequest` resets when they have no value. */
const resetNames: (keyof ECSServiceUpdateParams)[] = [
  "HealthCheckGracePeriodSeconds",
  "EnableECSManagedTags",
  "PropagateTags",
  "EnableExecuteCommand",
];

type ServiceOutput = NonNullable<DescribeServicesOutput["services"]>[number];

/** The `kept` params that ECS only returns with each deployment of a service. */
const deployedFields = {
  VolumeConfigurations: "volumeConfigurations",
  VpcLatticeConfigurations: "vpcLatticeConfigurations",
} as const;

const isDeployedParam = (name: string): name is keyof typeof deployedFields =>
  name in deployedFields;

/**
 * Returns true if no deployment of the service has the setting. Without a
 * primary deployment, as with an external deployment controller, it isn't
 * known, so this returns false.
 */
const isNotDeployed = (
  { deployments = [] }: ServiceOutput,
  name: keyof typeof deployedFields,
) =>
  deployments.some(({ status }) => status === "PRIMARY") &&
  deployments.every((deployment) => !deployment[deployedFields[name]]?.length);

const ecsServiceItems = {
  /** The short name or full Amazon Resource Name (ARN) of the cluster that you run your service on. If you do not specify a cluster, the default cluster is assumed. */
  ClusterArn: {
    propertyType: "param",
    presence: "required",
    immutable: true,
    secondaryKey: true,
    value: v.pipe(v.string(), v.regex(new RegExp("^arn:"))),
  },
  /** The ARN that identifies the service. */
  ServiceArn: {
    propertyType: "computed",
    presence: "required",
    primaryKey: true,
    value: v.string(),
  },
  /** The name of your service. */
  ServiceName: {
    propertyType: "param",
    presence: "required",
    immutable: true,
    value: v.string(),
  },
  /** Indicates whether to use Availability Zone rebalancing for the service. */
  AvailabilityZoneRebalancing: {
    propertyType: "param",
    presence: "optional",
    value: v.picklist(values.availabilityZoneRebalancing),
  },
  /** The name or full Amazon Resource Name (ARN) of the IAM role that allows Amazon ECS to make calls to your load balancer on your behalf. */
  Role: {
    propertyType: "param",
    presence: "optional",
    immutable: true,
    value: v.string(),
  },
  /** Optional deployment parameters that control how many tasks run during the deployment and the ordering of stopping and starting tasks. */
  DeploymentConfiguration: {
    propertyType: "param",
    presence: "optional",
    value: v.object({
      /** The deployment circuit breaker can only be used for services using the rolling update (ECS) deployment type. */
      deploymentCircuitBreaker: v.optional(
        v.object({
          /** Determines whether to use the deployment circuit breaker logic for the service. */
          enable: v.boolean(),
          /** Determines whether to configure Amazon ECS to roll back the service if a service deployment fails. */
          rollback: v.boolean(),
          /** Specifies whether the deployment circuit breaker resets its failure count when a task reaches a healthy state. */
          resetOnHealthyTask: v.optional(v.boolean()),
          /** The threshold configuration that controls when the deployment circuit breaker triggers. */
          thresholdConfiguration: v.optional(
            v.object({
              /** Determines how Amazon ECS uses value to calculate the failure threshold. */
              type: v.picklist(
                values[
                  "deploymentConfiguration.deploymentCircuitBreaker.thresholdConfiguration.type"
                ],
              ),
              /** Specifies the integer that Amazon ECS uses to calculate the failure threshold. */
              value: integer,
            }),
          ),
        }),
      ),
      /** If a service is using the rolling update (ECS) deployment type, the maximumPercent parameter represents an upper limit on the number of your service's tasks that are allowed in the RUNNING or PENDING state during a deployment, as a percentage of the desiredCount (rounded down to the nearest integer). */
      maximumPercent: v.optional(integer),
      /** If a service is using the rolling update (ECS) deployment type, the minimumHealthyPercent represents a lower limit on the number of your service's tasks that must remain in the RUNNING state during a deployment, as a percentage of the desiredCount (rounded up to the nearest integer). */
      minimumHealthyPercent: v.optional(integer),
      /** Information about the CloudWatch alarms. */
      alarms: v.optional(
        v.object({
          /** One or more CloudWatch alarm names. */
          alarmNames: v.array(v.string()),
          /** Determines whether to configure Amazon ECS to roll back the service if a service deployment fails. */
          rollback: v.boolean(),
          /** Determines whether to use the CloudWatch alarm option in the service deployment process. */
          enable: v.boolean(),
        }),
      ),
      /** The deployment strategy for the service. */
      strategy: v.optional(
        v.picklist(values["deploymentConfiguration.strategy"]),
      ),
      /** The time period when both blue and green service revisions are running simultaneously after the production traffic has shifted. */
      bakeTimeInMinutes: v.optional(integer),
      /** An array of deployment lifecycle hook objects to run custom logic or pause the deployment at specific stages of the deployment lifecycle. */
      lifecycleHooks: v.optional(
        v.array(
          v.object({
            /** The type of action the lifecycle hook performs. */
            targetType: v.optional(
              v.picklist(
                values["deploymentConfiguration.lifecycleHooks[].targetType"],
              ),
            ),
            /** The Amazon Resource Name (ARN) of the hook target. */
            hookTargetArn: v.optional(v.string()),
            /** The Amazon Resource Name (ARN) of the IAM role that grants Amazon ECS permission to call Lambda functions on your behalf. */
            roleArn: v.optional(v.string()),
            /** The lifecycle stages at which to run the hook. */
            lifecycleStages: v.optional(
              v.array(
                v.picklist(
                  values[
                    "deploymentConfiguration.lifecycleHooks[].lifecycleStages"
                  ],
                ),
              ),
            ),
            /** Use this field to specify custom parameters that Amazon ECS passes to your Lambda function on each invocation. */
            hookDetails: v.optional(v.any()),
            /** The timeout configuration for the lifecycle hook. */
            timeoutConfiguration: v.optional(
              v.object({
                /**
                 * The number of minutes Amazon ECS waits for the lifecycle hook to complete before taking the timeout action.
                 *
                 * Constraint: 1 to 20160
                 */
                timeoutInMinutes: v.optional(integer),
                /** The action Amazon ECS takes when the lifecycle hook times out. */
                action: v.optional(
                  v.picklist(
                    values[
                      "deploymentConfiguration.lifecycleHooks[].timeoutConfiguration.action"
                    ],
                  ),
                ),
              }),
            ),
          }),
        ),
      ),
      /** Configuration for linear deployment strategy. */
      linearConfiguration: v.optional(
        v.object({
          /** The percentage of production traffic to shift in each step during a linear deployment. */
          stepPercent: v.optional(v.number()),
          /** The amount of time in minutes to wait between each traffic shifting step during a linear deployment. */
          stepBakeTimeInMinutes: v.optional(integer),
        }),
      ),
      /** Configuration for canary deployment strategy. */
      canaryConfiguration: v.optional(
        v.object({
          /** The percentage of production traffic to shift to the new service revision during the canary phase. */
          canaryPercent: v.optional(v.number()),
          /** The amount of time in minutes to wait during the canary phase before shifting the remaining production traffic to the new service revision. */
          canaryBakeTimeInMinutes: v.optional(integer),
        }),
      ),
      /** The early success criteria configuration for a rolling deployment. */
      earlySuccessCriteria: v.optional(
        v.object({
          /** Specifies whether to use the early success criteria for the service deployment. */
          enable: v.boolean(),
          /**
           * The percentage of healthy tasks that the target service revision must reach before Amazon ECS considers the deployment successful.
           *
           * Constraint: 0 to 100
           */
          healthyPercent: v.optional(integer),
          /** The time when Amazon ECS removes the source revisions' tasks relative to deployment completion. */
          sourceServiceRevisionCleanup: v.optional(
            v.picklist(
              values[
                "deploymentConfiguration.earlySuccessCriteria.sourceServiceRevisionCleanup"
              ],
            ),
          ),
        }),
      ),
    }),
  },
  /**
   * An array of placement constraint objects to use for tasks in your service.
   *
   * Default: `[]`.
   */
  PlacementConstraints: {
    propertyType: "param",
    presence: "optional",
    default: [] as [],
    value: v.array(
      v.object({
        /** The type of constraint. */
        type: v.optional(v.picklist(values["placementConstraints[].type"])),
        /** A cluster query language expression to apply to the constraint. */
        expression: v.optional(v.string()),
      }),
    ),
  },
  /** The placement strategy objects to use for tasks in your service. */
  PlacementStrategy: {
    propertyType: "param",
    presence: "optional",
    value: v.array(
      v.object({
        /** The type of placement strategy. */
        type: v.optional(v.picklist(values["placementStrategy[].type"])),
        /** The field to apply the placement strategy against. */
        field: v.optional(v.string()),
      }),
    ),
  },
  /** The period of time, in seconds, that the Amazon ECS service scheduler ignores unhealthy Elastic Load Balancing, VPC Lattice, and container health checks after a task has first started. */
  HealthCheckGracePeriodSeconds: {
    propertyType: "param",
    presence: "optional",
    value: integer,
  },
  /** The scheduling strategy to use for the service. */
  SchedulingStrategy: {
    propertyType: "param",
    presence: "optional",
    immutable: true,
    value: v.picklist(values.schedulingStrategy),
  },
  /** The deployment controller to use for the service. */
  DeploymentController: {
    propertyType: "param",
    presence: "optional",
    value: v.object({
      /** The deployment controller type to use. */
      type: v.picklist(values["deploymentController.type"]),
    }),
  },
  /** Specifies whether to turn on Amazon ECS managed tags for the tasks within the service. */
  EnableECSManagedTags: {
    propertyType: "param",
    presence: "optional",
    value: v.boolean(),
  },
  /** Specifies whether to propagate the tags from the task definition to the task. */
  PropagateTags: {
    propertyType: "param",
    presence: "optional",
    value: v.picklist(values.propagateTags),
  },
  /** Determines whether the execute command functionality is turned on for the service. */
  EnableExecuteCommand: {
    propertyType: "param",
    presence: "optional",
    value: v.boolean(),
  },
  /** The family and revision (family:revision) or full ARN of the task definition to run in your service. If a revision isn't specified, the latest ACTIVE revision is used. */
  TaskDefinition: {
    propertyType: "param",
    presence: "optional",
    value: v.pipe(v.string(), v.regex(new RegExp("^arn:"))),
  },
  /**
   * A load balancer object representing the load balancers to use with your service. For more information, see Service load balancing in the Amazon Elastic Container Service Developer Guide.
   *
   * Default: `[]`.
   */
  LoadBalancers: {
    propertyType: "param",
    presence: "optional",
    default: [] as [],
    value: v.array(
      v.object({
        /** The full Amazon Resource Name (ARN) of the Elastic Load Balancing target group or groups associated with a service or task set. */
        targetGroupArn: v.optional(v.string()),
        /** The name of the load balancer to associate with the Amazon ECS service or task set. */
        loadBalancerName: v.optional(v.string()),
        /** The name of the container (as it appears in a container definition) to associate with the load balancer. */
        containerName: v.optional(v.string()),
        /** The port on the container to associate with the load balancer. This port must correspond to a containerPort in the task definition the tasks in the service are using. For tasks that use the EC2 launch type, the container instance they're launched on must allow ingress traffic on the hostPort of the port mapping. */
        containerPort: v.optional(integer),
        /** The advanced settings for the load balancer used in blue/green deployments. Specify the alternate target group, listener rules, and IAM role required for traffic shifting during blue/green deployments. */
        advancedConfiguration: v.optional(
          v.object({
            /** The Amazon Resource Name (ARN) of the alternate target group for Amazon ECS blue/green deployments. */
            alternateTargetGroupArn: v.optional(v.string()),
            /** The Amazon Resource Name (ARN) that that identifies the production listener rule (in the case of an Application Load Balancer) or listener (in the case for an Network Load Balancer) for routing production traffic. */
            productionListenerRule: v.optional(v.string()),
            /** The Amazon Resource Name (ARN) that identifies ) that identifies the test listener rule (in the case of an Application Load Balancer) or listener (in the case for an Network Load Balancer) for routing test traffic. */
            testListenerRule: v.optional(v.string()),
            /** The Amazon Resource Name (ARN) of the IAM role that grants Amazon ECS permission to call the Elastic Load Balancing APIs for you. */
            roleArn: v.optional(v.string()),
          }),
        ),
      }),
    ),
  },
  /**
   * The details of the service discovery registry to associate with this service. For more information, see Service discovery.
   *
   * Default: `[]`.
   */
  ServiceRegistries: {
    propertyType: "param",
    presence: "optional",
    default: [] as [],
    value: v.array(
      v.object({
        /** The Amazon Resource Name (ARN) of the service registry. The currently supported service registry is Cloud Map. For more information, see CreateService. */
        registryArn: v.optional(v.string()),
        /** The port value used if your service discovery service specified an SRV record. This field might be used if both the awsvpc network mode and SRV records are used. */
        port: v.optional(integer),
        /** The container name value to be used for your service discovery service. It's already specified in the task definition. If the task definition that your service task specifies uses the bridge or host network mode, you must specify a containerName and containerPort combination from the task definition. If the task definition that your service task specifies uses the awsvpc network mode and a type SRV DNS record is used, you must specify either a containerName and containerPort combination or a port value. However, you can't specify both. */
        containerName: v.optional(v.string()),
        /** The port value to be used for your service discovery service. It's already specified in the task definition. If the task definition your service task specifies uses the bridge or host network mode, you must specify a containerName and containerPort combination from the task definition. If the task definition your service task specifies uses the awsvpc network mode and a type SRV DNS record is used, you must specify either a containerName and containerPort combination or a port value. However, you can't specify both. */
        containerPort: v.optional(integer),
      }),
    ),
  },
  /** The number of instantiations of the specified task definition to place and keep running in your service. */
  DesiredCount: {
    propertyType: "param",
    presence: "optional",
    value: integer,
  },
  /** The infrastructure that you run your service on. For more information, see Amazon ECS launch types in the Amazon Elastic Container Service Developer Guide. */
  LaunchType: {
    propertyType: "param",
    presence: "optional",
    immutable: true,
    value: v.picklist(values.launchType),
  },
  /** The capacity provider strategy to use for the service. */
  CapacityProviderStrategy: {
    propertyType: "param",
    presence: "optional",
    value: v.array(
      v.object({
        /** The short name of the capacity provider. */
        capacityProvider: v.string(),
        /** The weight value designates the relative percentage of the total number of tasks launched that should use the specified capacity provider. The weight value is taken into consideration after the base value, if defined, is satisfied. */
        weight: v.optional(integer),
        /** The base value designates how many tasks, at a minimum, to run on the specified capacity provider for each service. Only one capacity provider in a capacity provider strategy can have a base defined. If no value is specified, the default value of 0 is used. */
        base: v.optional(integer),
      }),
    ),
  },
  /** The platform version that your tasks in the service are running on. A platform version is specified only for tasks using the Fargate launch type. If one isn't specified, the LATEST platform version is used. For more information, see Fargate platform versions in the Amazon Elastic Container Service Developer Guide. */
  PlatformVersion: {
    propertyType: "param",
    presence: "optional",
    value: v.string(),
  },
  /** The network configuration for the service. This parameter is required for task definitions that use the awsvpc network mode to receive their own elastic network interface, and it isn't supported for other network modes. For more information, see Task networking in the Amazon Elastic Container Service Developer Guide. */
  NetworkConfiguration: {
    propertyType: "param",
    presence: "optional",
    value: v.object({
      /** The VPC subnets and security groups that are associated with a task. */
      awsvpcConfiguration: v.optional(
        v.object({
          /** The IDs of the subnets associated with the task or service. There's a limit of 16 subnets that can be specified. */
          subnets: v.array(v.string()),
          /** The IDs of the security groups associated with the task or service. If you don't specify a security group, the default security group for the VPC is used. There's a limit of 5 security groups that can be specified. */
          securityGroups: v.optional(v.array(v.string())),
          /** Whether the task's elastic network interface receives a public IP address. */
          assignPublicIp: v.optional(
            v.picklist(
              values["networkConfiguration.awsvpcConfiguration.assignPublicIp"],
            ),
          ),
        }),
      ),
    }),
  },
  /**
   * The configuration for this service to discover and connect to services, and be discovered by, and connected from, other services within a namespace.
   *
   * ECS never returns it, so deploy can't detect a change made outside Notation.
   */
  ServiceConnectConfiguration: {
    propertyType: "param",
    presence: "optional",
    value: v.object({
      /** Specifies whether to use Service Connect with this service. */
      enabled: v.boolean(),
      /** The name or ARN of the Cloud Map namespace. By default that of the cluster. */
      namespace: v.optional(v.string()),
      /** The names and aliases that other ECS services use to connect to this service. */
      services: v.optional(
        v.array(
          v.object({
            /** The name of one of the portMappings in the task definition. */
            portName: v.string(),
            /** The name of the Cloud Map service that ECS creates. Unique within the namespace. */
            discoveryName: v.optional(v.string()),
            /** The names that client applications can use. At most 1. */
            clientAliases: v.optional(
              v.array(
                v.object({
                  /** The port that the proxy listens on in all of the tasks within the namespace. */
                  port: integer,
                  /** The name that client tasks use to connect to this service. */
                  dnsName: v.optional(v.string()),
                  /** The rules that route test traffic during blue/green deployments. */
                  testTrafficRules: v.optional(
                    v.object({
                      header: v.object({
                        /** The name of the HTTP header to examine. */
                        name: v.string(),
                        value: v.optional(
                          v.object({
                            /** The value that the header must have. */
                            exact: v.string(),
                          }),
                        ),
                      }),
                    }),
                  ),
                }),
              ),
            ),
            /** The port number for the Service Connect proxy to listen on. */
            ingressPortOverride: v.optional(integer),
            timeout: v.optional(
              v.object({
                /** How long an idle connection stays active. 0 disables the timeout. */
                idleTimeoutSeconds: v.optional(integer),
                /** How long to wait for a complete response. 0 disables the timeout. Not for TCP. */
                perRequestTimeoutSeconds: v.optional(integer),
              }),
            ),
            tls: v.optional(
              v.object({
                issuerCertificateAuthority: v.object({
                  /** The ARN of the AWS Private Certificate Authority certificate. */
                  awsPcaAuthorityArn: v.optional(v.string()),
                }),
                /** The AWS Key Management Service key. */
                kmsKey: v.optional(v.string()),
                /** The ARN of the IAM role that's associated with the TLS. */
                roleArn: v.optional(v.string()),
              }),
            ),
          }),
        ),
      ),
      /** The log configuration of the Service Connect proxy container. */
      logConfiguration: v.optional(
        v.object({
          /** The log driver to use for the container. */
          logDriver: v.picklist(
            values["serviceConnectConfiguration.logConfiguration.logDriver"],
          ),
          // The options of other drivers can be secrets, such as
          // `splunk-token`, and state would contain them as text.
          /** The options of the awslogs driver. Use secretOptions for any other option. */
          options: v.optional(
            v.strictObject({
              "awslogs-group": v.optional(v.string()),
              "awslogs-region": v.optional(v.string()),
              "awslogs-stream-prefix": v.optional(v.string()),
              "awslogs-create-group": v.optional(v.string()),
              "awslogs-datetime-format": v.optional(v.string()),
              "awslogs-multiline-pattern": v.optional(v.string()),
              mode: v.optional(v.string()),
              "max-buffer-size": v.optional(v.string()),
            }),
          ),
          /** The options whose values are secrets. */
          secretOptions: v.optional(
            v.array(
              v.object({
                /** The name of the option. */
                name: v.string(),
                /** The ARN of the secret in Secrets Manager or the parameter in SSM Parameter Store. */
                valueFrom: v.string(),
              }),
            ),
          ),
        }),
      ),
      /** The access logs of Service Connect. */
      accessLogConfiguration: v.optional(
        v.object({
          format: v.picklist(
            values["serviceConnectConfiguration.accessLogConfiguration.format"],
          ),
          /** Specifies whether the logs include query parameters. */
          includeQueryParameters: v.optional(
            v.picklist(
              values[
                "serviceConnectConfiguration.accessLogConfiguration.includeQueryParameters"
              ],
            ),
          ),
        }),
      ),
      /** The settings of the proxy container. Each setting can appear only once in the list. */
      containerConfigurations: v.optional(
        v.array(
          v.object({
            /** The log level of the proxy container. By default info. */
            logLevel: v.picklist(
              values[
                "serviceConnectConfiguration.containerConfigurations[].logLevel"
              ],
            ),
          }),
        ),
      ),
    }),
  },
  /**
   * The configuration of the volumes that the task definition configures at launch. ECS creates a volume for each task, and deletes it with the task.
   *
   * ECS never returns it, so deploy can't detect a change made outside Notation.
   */
  VolumeConfigurations: {
    propertyType: "param",
    presence: "optional",
    value: v.pipe(
      v.array(
        v.object({
          /** The name of the volume in the task definition. */
          name: v.string(),
          /** The Amazon EBS volume that ECS creates for each task. */
          managedEBSVolume: v.optional(
            v.object({
              /** Indicates whether the volume should be encrypted. */
              encrypted: v.optional(v.boolean()),
              /** The ARN of the KMS key to use for the encryption. */
              kmsKeyId: v.optional(v.string()),
              /** The volume type, such as gp3. */
              volumeType: v.optional(v.string()),
              /** The size of the volume in GiB. Required without a snapshotId. */
              sizeInGiB: v.optional(integer),
              /** The snapshot to create the volumes from. Required without a sizeInGiB. */
              snapshotId: v.optional(v.string()),
              /** The rate, in MiB/s, at which data is fetched from the snapshot. */
              volumeInitializationRate: v.optional(integer),
              /** The number of I/O operations per second (IOPS). */
              iops: v.optional(integer),
              /** The throughput in MiB/s. */
              throughput: v.optional(integer),
              /** The tags to apply to the volume. */
              tagSpecifications: v.optional(
                v.array(
                  v.object({
                    resourceType: v.picklist(
                      values[
                        "volumeConfigurations[].managedEBSVolume.tagSpecifications[].resourceType"
                      ],
                    ),
                    tags: v.optional(
                      v.array(
                        v.object({
                          key: v.optional(v.string()),
                          value: v.optional(v.string()),
                        }),
                      ),
                    ),
                    /** Whether to copy the tags of the task definition or the service to the volume. */
                    propagateTags: v.optional(
                      v.picklist(
                        values[
                          "volumeConfigurations[].managedEBSVolume.tagSpecifications[].propagateTags"
                        ],
                      ),
                    ),
                  }),
                ),
              ),
              /** The ARN of the IAM role with which ECS manages the volume. */
              roleArn: v.string(),
              /** The filesystem type of the volume. It must match that of a snapshot. */
              filesystemType: v.optional(
                v.picklist(
                  values[
                    "volumeConfigurations[].managedEBSVolume.filesystemType"
                  ],
                ),
              ),
            }),
          ),
        }),
      ),
      v.minLength(1, kept.VolumeConfigurations),
    ),
  },
  /**
   * The VPC Lattice target groups that ECS registers the tasks in.
   *
   * ECS never returns it, so deploy can't detect a change made outside Notation.
   */
  VpcLatticeConfigurations: {
    propertyType: "param",
    presence: "optional",
    value: v.pipe(
      v.array(
        v.object({
          /** The ARN of the IAM role with which ECS manages VPC Lattice. */
          roleArn: v.string(),
          /** The ARN of the target group. */
          targetGroupArn: v.string(),
          /** The name of one of the portMappings in the task definition. */
          portName: v.string(),
          /** The settings for blue/green deployments. */
          advancedConfiguration: v.optional(
            v.object({
              /** The ARN of the alternate target group. */
              alternateTargetGroupArn: v.optional(v.string()),
              /** The ARN of the listener or rule that routes production traffic. */
              productionListenerRule: v.optional(v.string()),
              /** The ARN of the listener or rule that routes test traffic. */
              testListenerRule: v.optional(v.string()),
            }),
          ),
        }),
      ),
      v.minLength(1, kept.VpcLatticeConfigurations),
    ),
  },
  /**
   * The resolution of the CPUUtilization and MemoryUtilization metrics in CloudWatch.
   *
   * ECS never returns it, so deploy can't detect a change made outside Notation.
   */
  Monitoring: {
    propertyType: "param",
    presence: "optional",
    value: v.object({
      metricConfigurations: v.optional(
        v.array(
          v.object({
            metricNames: v.array(v.string()),
            /** 20 or 60. By default 60. */
            resolutionSeconds: integer,
          }),
        ),
      ),
    }),
  },
  /**
   * The metadata that you apply to the service to help you categorize and organize them. Each tag consists of a key and an optional value, both of which you define. When a service is deleted, the tags are deleted as well.
   *
   * Default: `{}`.
   */
  Tags: {
    propertyType: "param",
    presence: "optional",
    default: {},
    value: v.record(v.string(), v.string()),
  },
} as const;

const createRequest = (params: ECSServiceCreateParams): CreateServiceInput => ({
  cluster: params.ClusterArn,
  serviceName: params.ServiceName,
  taskDefinition: params.TaskDefinition,
  availabilityZoneRebalancing: params.AvailabilityZoneRebalancing,
  loadBalancers: params.LoadBalancers,
  serviceRegistries: params.ServiceRegistries,
  desiredCount: params.DesiredCount,
  launchType: params.LaunchType,
  capacityProviderStrategy: params.CapacityProviderStrategy,
  platformVersion: params.PlatformVersion,
  role: params.Role,
  deploymentConfiguration: params.DeploymentConfiguration,
  placementConstraints: params.PlacementConstraints,
  placementStrategy: params.PlacementStrategy,
  networkConfiguration: params.NetworkConfiguration,
  healthCheckGracePeriodSeconds: params.HealthCheckGracePeriodSeconds,
  schedulingStrategy: params.SchedulingStrategy,
  deploymentController: params.DeploymentController,
  enableECSManagedTags: params.EnableECSManagedTags,
  propagateTags: params.PropagateTags,
  enableExecuteCommand: params.EnableExecuteCommand,
  serviceConnectConfiguration: params.ServiceConnectConfiguration,
  volumeConfigurations: params.VolumeConfigurations,
  vpcLatticeConfigurations: params.VpcLatticeConfigurations,
  monitoring: params.Monitoring,
  tags: tagList(params.Tags, "key", "value"),
});

/**
 * ECS can start a deployment for an update with Service Connect, volumes or
 * VPC Lattice. That replaces the tasks and deletes their volumes, so the
 * request has these only if they changed. After an interrupted update, `patch`
 * has the fields of that update again.
 */
const updateRequest = (
  key: ECSServiceKey,
  patch: Partial<ECSServiceUpdateParams>,
  params: ECSServiceUpdateParams,
): UpdateServiceInput => ({
  cluster: key.ClusterArn,
  service: key.ServiceArn,
  desiredCount: params.DesiredCount,
  taskDefinition: params.TaskDefinition,
  capacityProviderStrategy: params.CapacityProviderStrategy,
  deploymentConfiguration: params.DeploymentConfiguration,
  availabilityZoneRebalancing: params.AvailabilityZoneRebalancing,
  networkConfiguration: params.NetworkConfiguration,
  placementConstraints: params.PlacementConstraints ?? [],
  placementStrategy: params.PlacementStrategy,
  platformVersion: params.PlatformVersion,
  healthCheckGracePeriodSeconds: params.HealthCheckGracePeriodSeconds ?? 0,
  deploymentController: params.DeploymentController,
  enableExecuteCommand: params.EnableExecuteCommand ?? false,
  enableECSManagedTags: params.EnableECSManagedTags ?? false,
  loadBalancers: params.LoadBalancers ?? [],
  propagateTags: params.PropagateTags ?? "NONE",
  serviceRegistries: params.ServiceRegistries ?? [],
  monitoring: params.Monitoring,
  ...("ServiceConnectConfiguration" in patch && {
    serviceConnectConfiguration: params.ServiceConnectConfiguration,
  }),
  ...("VolumeConfigurations" in patch && {
    volumeConfigurations: params.VolumeConfigurations,
  }),
  ...("VpcLatticeConfigurations" in patch && {
    vpcLatticeConfigurations: params.VpcLatticeConfigurations,
  }),
});

const readRequest = (key: ECSServiceKey) => ({
  cluster: key.ClusterArn,
  services: [key.ServiceArn],
  include: ["TAGS" as const],
});

const deleteRequest = (key: ECSServiceKey) => ({
  cluster: key.ClusterArn,
  service: key.ServiceArn,
  force: true,
});

const readParams = (output: ServiceOutput) => ({
  AvailabilityZoneRebalancing: output.availabilityZoneRebalancing,
  DeploymentConfiguration: output.deploymentConfiguration,
  PlacementConstraints: output.placementConstraints,
  PlacementStrategy: output.placementStrategy,
  HealthCheckGracePeriodSeconds: output.healthCheckGracePeriodSeconds,
  DeploymentController: output.deploymentController,
  EnableECSManagedTags: output.enableECSManagedTags,
  PropagateTags: output.propagateTags,
  EnableExecuteCommand: output.enableExecuteCommand,
  TaskDefinition: output.taskDefinition,
  LoadBalancers: output.loadBalancers,
  ServiceRegistries: output.serviceRegistries,
  DesiredCount: output.desiredCount,
  CapacityProviderStrategy: output.capacityProviderStrategy,
  PlatformVersion: output.platformVersion,
  NetworkConfiguration: output.networkConfiguration,
});

const readOutput = async (key: ECSServiceKey) => {
  let output: ServiceOutput | undefined;
  const ecs = ecsClient();
  try {
    output = await findEntry(
      async () => {
        const page = await ecs.describeServices(readRequest(key));
        return {
          entries: page.services?.filter(
            (entry) => !["INACTIVE"].includes(String(entry.status)),
          ),
          failures: [
            ...(page.failures ?? []).filter(
              (entry) => !["MISSING"].includes(String(entry.reason)),
            ),
          ],
        };
      },
      (entry) => [entry.serviceArn],
      [key.ServiceArn],
    );
  } catch (error) {
    const known = matchError(error, ecs.describeServices);
    if (known?.kind !== "not found") {
      throw mapToStandardError(error, { known });
    }
  }
  if (!output) {
    throw new ResourceNotFoundError("ECSService was not found");
  }
  return output;
};

/**
 * Maintains tasks from a task definition and controls how ECS deploys and
 * routes traffic to them.
 *
 * Follows the blueprint `aws/ecs/service` at version 1.0.0.
 */
export const ECSService = ecsService
  .defineSchema(ecsServiceItems)
  .defineOperations({
    create: async (params) => {
      const ecs = ecsClient();
      try {
        const output = await ecs.createService(createRequest(params));
        if (
          output == null ||
          output.service.serviceArn == null ||
          output.service.serviceArn === ""
        ) {
          throw new Error(
            "Create did not return ServiceArn. Check the provider before retrying.",
          );
        }
        return { ServiceArn: output.service.serviceArn };
      } catch (error) {
        const known = matchError(error);
        if (known?.kind === "already exists") throw error;
        throw mapToStandardCreateError(error, { known });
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
      for (const name of keptNames) {
        if (!(name in patch) || params[name] !== undefined) continue;
        // `rejectChange` refuses to remove a recorded value. So only an
        // unfinished update had this one, and ECS may have refused it.
        if (isDeployedParam(name) && isNotDeployed(await readOutput(key), name))
          continue;
        throw new Error(kept[name]);
      }
      const ecs = ecsClient();
      if (Object.keys(patch).some((name) => name !== "Tags")) {
        const current = readParams(await readOutput(key));
        // The grace period goes with the load balancers.
        const losesBalancers =
          "LoadBalancers" in patch && !params.LoadBalancers?.length;
        const names = resetNames.filter(
          (name) => !losesBalancers || name !== "HealthCheckGracePeriodSeconds",
        );
        const unset = unsetSettings(patch, params, current, names);
        try {
          await ecs.updateService(
            updateRequest(key, patch, { ...params, ...unset }),
          );
        } catch (error) {
          throw explainUnsetSettings(mapToStandardError(error), unset);
        }
      }
      if (!("Tags" in patch)) return;
      const output = await readOutput(key);
      const target = key.ServiceArn;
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

    delete: async (key, _state, context) =>
      keepContext(context, async () => {
        if (context?.deleting) {
          const output = await readOutput(key).catch((error) => {
            if (ResourceNotFoundError.is(error)) return undefined;
            throw error;
          });
          if (!output) return;
          throw waiting("the service to delete ECSService", context);
        }
        const ecs = ecsClient();
        try {
          await ecs.deleteService(deleteRequest(key));
        } catch (error) {
          const known = matchError(error, ecs.deleteService);
          if (known?.kind === "not found") return;
          throw mapToStandardError(error, { known });
        }
        throw waiting("the service to delete ECSService", context, {
          deleting: true,
        });
      }),

    rejectChange: (previous, desired, { replace }) => {
      if (replace)
        return "Replacing this ECSService would delete its running tasks, their local data and their EBS volumes.";
      if (!desired || isUnknownAfterApply(desired)) return undefined;
      const removed = keptNames.find(
        (name) => previous[name] !== undefined && desired[name] === undefined,
      );
      return removed && kept[removed];
    },
  });

export type ECSServiceInstance = InstanceType<typeof ECSService>;
