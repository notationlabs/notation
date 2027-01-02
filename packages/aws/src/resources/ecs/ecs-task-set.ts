// Checking level: untested
import { randomUUID } from "node:crypto";
import {
  resource,
  ResourceCreationUnknownError,
  ResourceDeletionRefusedError,
  ResourceNotFoundError,
} from "@notation/resource";
import { matchError } from "@notation/blueprints-core";
import type { DescribeTaskSetsOutput } from "@notation/blueprints-aws-ecs";
import * as v from "valibot";
import { tagsValue } from "src/resources/tags";
import {
  mapToStandardCreateError,
  mapToStandardError,
} from "src/resources/utils/errors";
import { checkCreated, createdKey } from "src/resources/utils/finish-create";
import { finishLongCreate } from "src/resources/utils/finish-long-create";
import { isSet } from "src/resources/utils/is-set";
import { optionalPackage } from "src/resources/utils/optional-package";
import { tagList, type Tags } from "src/resources/utils/tags";
import { keepContext, waiting } from "src/resources/utils/wait";
import { ecsClient } from "./client";
import { ECSService } from "./ecs-service";
import { arn, described, messageOf, text, whole } from "./shared";

const values = (
  await optionalPackage(
    "ecs",
    () => import("@notation/blueprints-aws-ecs/task-set"),
  )
).values;

const settings = {
  NetworkConfiguration: v.strictObject({
    awsvpcConfiguration: v.strictObject({
      subnets: v.pipe(v.array(text), v.minLength(1)),
      securityGroups: v.optional(v.array(text)),
      assignPublicIp: v.optional(
        v.picklist(
          values["networkConfiguration.awsvpcConfiguration.assignPublicIp"],
        ),
      ),
    }),
  }),
  LoadBalancers: v.array(
    v.strictObject({
      targetGroupArn: v.optional(text),
      loadBalancerName: v.optional(text),
      containerName: v.optional(text),
      containerPort: v.optional(whole(0, 65535)),
    }),
  ),
  ServiceRegistries: v.array(
    v.strictObject({
      registryArn: v.optional(text),
      port: v.optional(whole(0, 65535)),
      containerName: v.optional(text),
      containerPort: v.optional(whole(0, 65535)),
    }),
  ),
  CapacityProviderStrategy: v.pipe(
    v.array(
      v.strictObject({
        capacityProvider: text,
        weight: v.optional(whole(0, 1000)),
        base: v.optional(whole(0, 100_000)),
      }),
    ),
    v.minLength(1),
  ),
  Scale: v.strictObject({
    value: v.pipe(v.number(), v.minValue(0)),
    unit: v.picklist(values["scale.unit"]),
  }),
};

type Setting<Name extends keyof typeof settings> = v.InferOutput<
  (typeof settings)[Name]
>;

export type ECSTaskSetKey = {
  ClusterArn: string;
  ServiceArn: string;
  TaskSetArn: string;
};

export type ECSTaskSetUpdateParams = { Scale: Setting<"Scale"> };

export type ECSTaskSetCreateParams = {
  ClusterArn: string;
  ServiceArn: string;
  TaskDefinition: string;
  ExternalId?: string;
  NetworkConfiguration?: Setting<"NetworkConfiguration">;
  LoadBalancers?: Setting<"LoadBalancers">;
  ServiceRegistries?: Setting<"ServiceRegistries">;
  LaunchType?: (typeof values)["launchType"][number];
  CapacityProviderStrategy?: Setting<"CapacityProviderStrategy">;
  PlatformVersion?: string;
  Tags?: Tags;
} & ECSTaskSetUpdateParams;

export type ECSTaskSetSchema = {
  Key: ECSTaskSetKey;
  CreateParams: ECSTaskSetCreateParams;
  UpdateParams: ECSTaskSetUpdateParams;
  ReadResult: {};
};

const ecsTaskSet = resource<ECSTaskSetSchema>({
  type: "aws/ecs/ECSTaskSet",
  provider: "@notation/aws/resources/ecs",
  // A delete is possible only when no tasks are left.
  deletes: false,
  untested: true,
  // A task set is a part of its service, so it goes with the service.
  blocksDeleteOf: [ECSService.type],
});

const fixedMessage = (name: string) =>
  `ECS can't change ${name} of a task set, and a new one would stop the tasks of this one. Set it back. To change it, declare another task set with its own ID, move the traffic to it, and then remove this one.`;

const fixed = <const Name extends string, Value>(
  name: Name,
  value: v.GenericSchema<Value>,
) =>
  ({
    propertyType: "param",
    presence: "optional",
    immutable: true,
    value,
    rejectReplace: () => fixedMessage(name),
  }) as const;

const ecsTaskSetSchema = ecsTaskSet.defineSchema({
  ClusterArn: {
    ...fixed("ClusterArn", arn),
    presence: "required",
    secondaryKey: true,
  },
  /** A service whose `DeploymentController` has the type `EXTERNAL`. */
  ServiceArn: {
    ...fixed("ServiceArn", arn),
    presence: "required",
    secondaryKey: true,
  },
  TaskSetArn: {
    propertyType: "computed",
    presence: "required",
    primaryKey: true,
    value: v.string(),
  },
  /** The ARN of the task definition, with its revision. */
  TaskDefinition: { ...fixed("TaskDefinition", arn), presence: "required" },
  /** The ID of the task set in the system that controls the deployment. */
  ExternalId: fixed("ExternalId", text),
  NetworkConfiguration: fixed(
    "NetworkConfiguration",
    settings.NetworkConfiguration,
  ),
  LoadBalancers: fixed("LoadBalancers", settings.LoadBalancers),
  ServiceRegistries: fixed("ServiceRegistries", settings.ServiceRegistries),
  /** Set this or `CapacityProviderStrategy`, or neither. */
  LaunchType: fixed("LaunchType", v.picklist(values.launchType)),
  CapacityProviderStrategy: fixed(
    "CapacityProviderStrategy",
    settings.CapacityProviderStrategy,
  ),
  PlatformVersion: fixed("PlatformVersion", text),
  Tags: fixed("Tags", tagsValue),
  /** The share of the `DesiredCount` of the service that the task set runs. */
  Scale: {
    propertyType: "param",
    presence: "required",
    value: settings.Scale,
  },
} as const);

const KIND = "ECSTaskSet";

/**
 * Untested. Replacement is disabled. Tasks of a service that has an external
 * deployment controller. Only `Scale` can change. Deploy and destroy delete the
 * task set only after it was scaled to 0.
 *
 * Follows the blueprint `aws/ecs/task-set` at version 1.0.0.
 */
export const ECSTaskSet = ecsTaskSetSchema.defineOperations({
  create: async (params, context) => {
    const TaskSetArn = createdKey(context) ?? (await createTaskSet(params));
    const key = { ...params, TaskSetArn };
    await finishLongCreate(KIND, TaskSetArn, context, async (current) =>
      checkSteady(await readTaskSet(key), params.Scale, current),
    );
    return { TaskSetArn };
  },

  // The params that can't change are left out.
  read: async (key) => {
    checkCreated(KIND, key.TaskSetArn);
    const live = await readTaskSet(key);
    return {
      ClusterArn: key.ClusterArn,
      ServiceArn: key.ServiceArn,
      TaskSetArn: key.TaskSetArn,
      Scale: {
        value: live.scale?.value ?? 0,
        unit: live.scale?.unit ?? "PERCENT",
      },
    };
  },

  update: async (key, patch, params, _state, context) =>
    keepContext(context, async () => {
      if (!("Scale" in patch)) return;
      if (context?.updated) {
        return checkSteady(await readTaskSet(key), params.Scale, context);
      }
      try {
        await ecsClient().updateTaskSet({
          cluster: key.ClusterArn,
          service: key.ServiceArn,
          taskSet: key.TaskSetArn,
          scale: params.Scale,
        });
      } catch (error) {
        throw mapToStandardError(error);
      }
      throw waiting(`ECS to scale ${key.TaskSetArn}`, context, {
        updated: true,
      });
    }),

  // Never uses `force`, which would stop tasks that serve traffic.
  delete: async (key, _state, context) =>
    keepContext(context, async () => {
      const live = await findTaskSet(key);
      if (!live) return;
      if ((live.scale?.value ?? 0) > 0) {
        throw new ResourceDeletionRefusedError(
          `Refusing to delete the task set ${key.TaskSetArn}, because it is scaled to ${live.scale?.value}%. ${SCALE_DOWN}`,
        );
      }
      if (live.runningCount + live.pendingCount > 0) {
        throw waiting(`ECS to stop the tasks of ${key.TaskSetArn}`, context);
      }
      const ecs = ecsClient();
      try {
        await ecs.deleteTaskSet({
          cluster: key.ClusterArn,
          service: key.ServiceArn,
          taskSet: key.TaskSetArn,
        });
      } catch (error) {
        const known = matchError(error, ecs.deleteTaskSet);
        if (known?.kind === "not found") return;
        if (known?.kind === "refused" || known?.kind === "invalid input") {
          throw new ResourceDeletionRefusedError(
            `ECS refused to delete the task set ${key.TaskSetArn}: ${messageOf(error)}`,
            { cause: error },
          );
        }
        throw mapToStandardError(error, { known });
      }
    }),

  rejectChange: (previous, desired, { replace }) => {
    if (replace) return "Replacing this task set would stop its tasks.";
    const scale = previous.Scale?.value;
    return !desired && typeof scale === "number" && scale > 0
      ? `This task set is no longer in your code, but it is scaled to ${scale}%. ${SCALE_DOWN}`
      : undefined;
  },

  deriveParams: ({ config }) => {
    if (
      isSet(config, "LaunchType") &&
      isSet(config, "CapacityProviderStrategy")
    ) {
      throw new Error("Set either LaunchType or CapacityProviderStrategy.");
    }
    return {};
  },
});

export type ECSTaskSetInstance = InstanceType<typeof ECSTaskSet>;

const SCALE_DOWN =
  "Move the traffic to another task set, set the value of Scale to 0 and deploy, and then remove this one.";

type LiveTaskSet = DescribeTaskSetsOutput["taskSets"][number];

async function createTaskSet(params: ECSTaskSetCreateParams): Promise<string> {
  const ecs = ecsClient();
  let created: string | undefined;
  try {
    const output = await ecs.createTaskSet({
      cluster: params.ClusterArn,
      service: params.ServiceArn,
      taskDefinition: params.TaskDefinition,
      externalId: params.ExternalId,
      networkConfiguration: params.NetworkConfiguration,
      loadBalancers: params.LoadBalancers,
      serviceRegistries: params.ServiceRegistries,
      launchType: params.LaunchType,
      capacityProviderStrategy: params.CapacityProviderStrategy,
      platformVersion: params.PlatformVersion,
      scale: params.Scale,
      tags: tagList(params.Tags, "key", "value"),
      // The SDK sends the same token when it sends the request again.
      clientToken: randomUUID(),
    });
    created = output.taskSet?.taskSetArn;
  } catch (error) {
    throw mapToStandardCreateError(error, {
      known: matchError(error, ecs.createTaskSet),
    });
  }
  if (!created) {
    throw new ResourceCreationUnknownError(
      `ECS returned no ARN for the new task set. Look at the task sets of ${params.ServiceArn} before you deploy again.`,
    );
  }
  return created;
}

async function findTaskSet(
  key: ECSTaskSetKey,
): Promise<LiveTaskSet | undefined> {
  const entries = await described(async () => {
    const { taskSets, failures } = await ecsClient().describeTaskSets({
      cluster: key.ClusterArn,
      service: key.ServiceArn,
      taskSets: [key.TaskSetArn],
    });
    return { entries: taskSets, failures };
  });
  return entries?.find(({ taskSetArn }) => taskSetArn === key.TaskSetArn);
}

async function readTaskSet(key: ECSTaskSetKey): Promise<LiveTaskSet> {
  const live = await findTaskSet(key);
  if (!live) throw new ResourceNotFoundError("ECSTaskSet was not found");
  return live;
}

function checkSteady(
  live: LiveTaskSet,
  wanted: Setting<"Scale">,
  context: Parameters<typeof waiting>[1],
): void {
  if (
    live.scale?.value === wanted.value &&
    live.stabilityStatus === "STEADY_STATE"
  ) {
    return;
  }
  throw waiting(
    `the tasks of ${live.taskSetArn} (${live.runningCount} of ${live.computedDesiredCount} are running). If they don't start, look at the stopped tasks in ECS`,
    context,
  );
}
