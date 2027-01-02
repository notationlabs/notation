// Checking level: untested
import * as v from "valibot";
import { matchError } from "@notation/blueprints-core";
import type { DescribeTargetHealthOutput } from "@notation/blueprints-aws-elastic-load-balancing-v2";
import {
  resource,
  ResourceNotFoundError,
  ResourceOperationPendingError,
} from "@notation/resource";
import {
  mapToStandardCreateError,
  mapToStandardError,
} from "src/resources/utils/errors";
import { keepContext } from "src/resources/utils/wait";
import { waitingLong } from "src/resources/utils/wait-long";
import { elasticLoadBalancingV2Client } from "./client";
import { ElasticLoadBalancingV2TargetGroup } from "./elastic-load-balancing-v2-target-group";
import { remove } from "./shared";

const NAME = "ElasticLoadBalancingV2TargetRegistration";

export type ElasticLoadBalancingV2TargetRegistrationKey = {
  TargetGroupArn: string;
  Id: string;
  Port?: number;
};

export type ElasticLoadBalancingV2TargetRegistrationCreateParams =
  ElasticLoadBalancingV2TargetRegistrationKey & {
    AvailabilityZone?: string;
    QuicServerId?: string;
  };

export type ElasticLoadBalancingV2TargetRegistrationSchema = {
  Key: ElasticLoadBalancingV2TargetRegistrationKey;
  CreateParams: ElasticLoadBalancingV2TargetRegistrationCreateParams;
  UpdateParams: {};
  ReadResult: {};
};

const elasticLoadBalancingV2TargetRegistration =
  resource<ElasticLoadBalancingV2TargetRegistrationSchema>({
    type: "aws/elastic-load-balancing-v2/ElasticLoadBalancingV2TargetRegistration",
    provider: "@notation/aws/resources/elastic-load-balancing-v2",
    deletes: "traffic to the target",
    untested: true,
    requireCreateResult: true,
    readLagsCreate: true,
    blocksDeleteOf: [ElasticLoadBalancingV2TargetGroup.type],
  });

/**
 * Untested. Replacement is disabled. An instance, IP address, Lambda function
 * or Application Load Balancer that gets traffic from a target group. Deploy
 * refuses a target that is already registered. If someone else registers it
 * between the read and the create, deploy takes the registration over.
 *
 * Deploy doesn't wait until the target is healthy, but it waits until a removed
 * target has finished its requests. It can't see whether the Availability Zone
 * or the QUIC server ID differs from your code.
 *
 * Follows the blueprint `aws/elastic-load-balancing-v2/target-registration` at version 1.0.0.
 */
export const ElasticLoadBalancingV2TargetRegistration =
  elasticLoadBalancingV2TargetRegistration
    .defineSchema({
      /** The ARN of the target group. */
      TargetGroupArn: {
        propertyType: "param",
        presence: "required",
        immutable: true,
        primaryKey: true,
        value: v.string(),
      },
      /**
       * An instance ID, an IP address, or the ARN of a Lambda function or an
       * Application Load Balancer, as the type of the group says.
       */
      Id: {
        propertyType: "param",
        presence: "required",
        immutable: true,
        secondaryKey: true,
        value: v.string(),
      },
      /** The port of the target. The default is the port of the group. */
      Port: {
        propertyType: "param",
        presence: "optional",
        immutable: true,
        secondaryKey: true,
        value: v.pipe(
          v.number(),
          v.integer(),
          v.minValue(1),
          v.maxValue(65535),
        ),
      },
      /** The zone of an IP address outside the VPC of the group, or `all`. */
      AvailabilityZone: {
        propertyType: "param",
        presence: "optional",
        immutable: true,
        value: v.string(),
      },
      /** [QUIC and TCP_QUIC] An ID that is unique in the listener. */
      QuicServerId: {
        propertyType: "param",
        presence: "optional",
        immutable: true,
        value: v.pipe(v.string(), v.minLength(1), v.maxLength(256)),
      },
    } as const)
    .defineOperations({
      create: async (params) => {
        const existing = await describe(params);
        if (existing && isDraining(existing)) {
          // AWS hasn't made anything yet, so the error has no context.
          throw new ResourceOperationPendingError(
            `Waiting for ${params.Id} to leave the target group, before deploy registers it again`,
            { retryAfterMs: 20_000 },
          );
        }
        if (existing) {
          throw new Error(
            `The target ${params.Id} is already registered in ${params.TargetGroupArn}, and Notation can't confirm that this deployment did it. An interrupted deploy can have done it. If nothing else manages it, such as an Auto Scaling group or an ECS service, deregister it and deploy again.`,
          );
        }
        try {
          await elasticLoadBalancingV2Client().registerTargets({
            TargetGroupArn: params.TargetGroupArn,
            Targets: [
              {
                ...target(params),
                AvailabilityZone: params.AvailabilityZone,
                QuicServerId: params.QuicServerId,
              },
            ],
          });
        } catch (error) {
          throw mapToStandardCreateError(error);
        }
      },

      read: async (key) => {
        const live = await describe(key);
        if (!live || isDraining(live)) {
          throw new ResourceNotFoundError(`${NAME} was not found`);
        }
        return {
          TargetGroupArn: key.TargetGroupArn,
          Id: key.Id,
          Port: key.Port,
        };
      },

      // A target keeps its open connections for up to an hour, which is the
      // longest deregistration delay of a group.
      delete: (key, _state, context) =>
        keepContext(context, async () => {
          if (!context?.deregistered) {
            // AWS can refuse a target that has left, such as a terminated one.
            if (!(await describe(key))) return;
            await remove(() =>
              elasticLoadBalancingV2Client().deregisterTargets({
                TargetGroupArn: key.TargetGroupArn,
                Targets: [target(key)],
              }),
            );
          }
          const waits = { ...context, deregistered: true };
          await keepContext(waits, async () => {
            if (await describe(key)) {
              throw waitingLong(`${key.Id} to finish its requests`, waits);
            }
          });
        }),

      rejectChange: (_previous, _desired, { replace }) =>
        replace
          ? "Replacing this registration would stop the traffic to the target. Declare the new target with another ID, deploy, then remove this one."
          : undefined,
    });

export type ElasticLoadBalancingV2TargetRegistrationInstance = InstanceType<
  typeof ElasticLoadBalancingV2TargetRegistration
>;

type Key = ElasticLoadBalancingV2TargetRegistrationKey;
type Live = DescribeTargetHealthOutput["TargetHealthDescriptions"][number];

const target = ({ Id, Port }: Key) => ({ Id, Port });

/** Whether someone has deregistered the target, which still has connections. */
const isDraining = (live: Live): boolean =>
  live.TargetHealth?.Reason === "Target.DeregistrationInProgress";

/**
 * Returns the target, or undefined if it isn't registered. AWS then answers
 * with the reason `Target.NotRegistered` or the error `InvalidTarget`. A
 * registered target can be `unused` too, so its state alone doesn't show that.
 */
async function describe(key: Key): Promise<Live | undefined> {
  let live;
  try {
    const { TargetHealthDescriptions = [] } =
      await elasticLoadBalancingV2Client().describeTargetHealth({
        TargetGroupArn: key.TargetGroupArn,
        Targets: [target(key)],
      });
    if (TargetHealthDescriptions.length > 1) {
      throw new Error(
        `AWS returned ${TargetHealthDescriptions.length} targets for ${key.Id}`,
      );
    }
    live = TargetHealthDescriptions[0];
  } catch (error) {
    const known = matchError(error);
    if (
      known?.kind === "not found" ||
      known?.code === "InvalidTargetException"
    ) {
      return undefined;
    }
    throw mapToStandardError(error, { known });
  }
  return live?.TargetHealth?.Reason === "Target.NotRegistered"
    ? undefined
    : live;
}
