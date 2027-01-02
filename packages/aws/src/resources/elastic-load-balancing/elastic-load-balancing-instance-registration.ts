// Checking level: untested
import * as v from "valibot";
import { matchError } from "@notation/blueprints-core";
import {
  resource,
  ResourceNotFoundError,
  type ResourceOperationContext,
} from "@notation/resource";
import { orMissing, remove } from "src/resources/utils/calls";
import {
  mapToStandardCreateError,
  mapToStandardError,
} from "src/resources/utils/errors";
import { keepContext } from "src/resources/utils/wait";
import { waitingLong } from "src/resources/utils/wait-long";
import { elasticLoadBalancingClient } from "./client";
import { ElasticLoadBalancingLoadBalancer } from "./elastic-load-balancing-load-balancer";
import {
  describeLoadBalancer,
  describeParent,
  type LiveLoadBalancer,
} from "./shared";

const NAME = "ElasticLoadBalancingInstanceRegistration";

export type ElasticLoadBalancingInstanceRegistrationKey = {
  LoadBalancerName: string;
  InstanceId: string;
};

export type ElasticLoadBalancingInstanceRegistrationSchema = {
  Key: ElasticLoadBalancingInstanceRegistrationKey;
  CreateParams: ElasticLoadBalancingInstanceRegistrationKey;
  UpdateParams: {};
  ReadResult: {};
};

const elasticLoadBalancingInstanceRegistration =
  resource<ElasticLoadBalancingInstanceRegistrationSchema>({
    type: "aws/elastic-load-balancing/ElasticLoadBalancingInstanceRegistration",
    provider: "@notation/aws/resources/elastic-load-balancing",
    deletes: "traffic to the instance",
    untested: true,
    requireCreateResult: true,
    readLagsCreate: true,
    blocksDeleteOf: [ElasticLoadBalancingLoadBalancer.type],
  });

// The health of an instance can't show whether it is registered, because AWS
// also returns an instance that has left.
const isRegistered = (live: LiveLoadBalancer, id: string): boolean =>
  Boolean(live.Instances?.some(({ InstanceId }) => InstanceId === id));

/**
 * Untested. Replacement is disabled. An EC2 instance that gets traffic from a
 * Classic Load Balancer. Deploy refuses an instance that is already
 * registered. If someone else registers it between the read and the create,
 * deploy takes the registration over. Deploy doesn't wait until the instance
 * is healthy, but it waits until a removed instance has finished its requests.
 *
 * Follows the blueprint `aws/elastic-load-balancing/instance-registration` at version 1.0.0.
 */
export const ElasticLoadBalancingInstanceRegistration =
  elasticLoadBalancingInstanceRegistration
    .defineSchema({
      /** The name of the load balancer. */
      LoadBalancerName: {
        propertyType: "param",
        presence: "required",
        immutable: true,
        primaryKey: true,
        value: v.string(),
      },
      /** The ID of a running instance in the VPC of the load balancer. */
      InstanceId: {
        propertyType: "param",
        presence: "required",
        immutable: true,
        secondaryKey: true,
        value: v.string(),
      },
    } as const)
    .defineOperations({
      create: async ({ LoadBalancerName, InstanceId }) => {
        const live = await describeParent(LoadBalancerName);
        if (isRegistered(live, InstanceId)) {
          throw new Error(
            `The instance ${InstanceId} is already registered with ${LoadBalancerName}, and Notation can't confirm that this deployment did it. An interrupted deploy can have done it. If nothing else manages it, such as an Auto Scaling group, deregister it and deploy again.`,
          );
        }
        try {
          await elasticLoadBalancingClient().registerInstancesWithLoadBalancer({
            LoadBalancerName,
            Instances: [{ InstanceId }],
          });
        } catch (error) {
          throw mapToStandardCreateError(error);
        }
      },

      read: async ({ LoadBalancerName, InstanceId }) => {
        const live = await describeLoadBalancer(NAME, LoadBalancerName);
        if (!isRegistered(live, InstanceId)) {
          throw new ResourceNotFoundError(`${NAME} was not found`);
        }
        return { LoadBalancerName, InstanceId };
      },

      delete: (key, _state, context) =>
        keepContext(context, async () => {
          if (!context?.deregistered) await deregister(key);
          await waitUntilDrained(key, { ...context, deregistered: true });
        }),

      rejectChange: (_previous, _desired, { replace }) =>
        replace
          ? "Replacing this registration would stop the traffic to the instance. Declare the new instance with another ID, deploy, then remove this one."
          : undefined,
    });

export type ElasticLoadBalancingInstanceRegistrationInstance = InstanceType<
  typeof ElasticLoadBalancingInstanceRegistration
>;

type Key = ElasticLoadBalancingInstanceRegistrationKey;

/** Whether the instance is in the list of the load balancer's instances. */
async function isListed({ LoadBalancerName, InstanceId }: Key) {
  const live = await orMissing(describeLoadBalancer(NAME, LoadBalancerName));
  return Boolean(live && isRegistered(live, InstanceId));
}

async function deregister(key: Key): Promise<void> {
  // AWS refuses an instance that has left, such as a terminated one.
  if (!(await isListed(key))) return;
  await remove(() =>
    elasticLoadBalancingClient().deregisterInstancesFromLoadBalancer({
      LoadBalancerName: key.LoadBalancerName,
      Instances: [{ InstanceId: key.InstanceId }],
    }),
  );
}

/**
 * Waits while the instance finishes its requests, which connection draining
 * allows for up to an hour. AWS reports it as `InService` until then.
 */
async function waitUntilDrained(
  key: Key,
  context: ResourceOperationContext,
): Promise<void> {
  await keepContext(context, async () => {
    if ((await isListed(key)) || (await isServing(key))) {
      throw waitingLong(`${key.InstanceId} to finish its requests`, context);
    }
  });
}

async function isServing({ LoadBalancerName, InstanceId }: Key) {
  try {
    const { InstanceStates } =
      await elasticLoadBalancingClient().describeInstanceHealth({
        LoadBalancerName,
        Instances: [{ InstanceId }],
      });
    return Boolean(
      InstanceStates?.some(
        (entry) =>
          entry.InstanceId === InstanceId && entry.State !== "OutOfService",
      ),
    );
  } catch (error) {
    const known = matchError(error);
    if (
      known?.kind === "not found" ||
      known?.code === "InvalidEndPointException"
    ) {
      return false;
    }
    throw mapToStandardError(error, { known });
  }
}
