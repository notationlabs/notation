// Checking level: untested
import * as v from "valibot";
import {
  resource,
  ResourceNotFoundError,
  type ResourceOperationContext,
} from "@notation/resource";
import { orMissing } from "src/resources/utils/calls";
import { cloudMapClient } from "./client";
import { CloudMapService } from "./cloud-map-service";
import {
  change,
  changeWithOperation,
  createWithOperation,
  isAnswerLost,
  isStarted,
  ownId,
  read,
  remove,
} from "./shared";

const NAME = "CloudMapInstance";

const INIT_HEALTH = "AWS_INIT_HEALTH_STATUS";
const EC2_INSTANCE = "AWS_EC2_INSTANCE_ID";
const IPV4 = "AWS_INSTANCE_IPV4";

export type CloudMapInstanceKey = { ServiceId: string; InstanceId: string };

export type CloudMapInstanceUpdateParams = {
  /**
   * All attributes of the instance, such as `AWS_INSTANCE_IPV4`. Anyone who may
   * discover the instance can read them.
   */
  Attributes: Record<string, string>;
};

export type CloudMapInstanceSchema = {
  Key: CloudMapInstanceKey;
  CreateParams: CloudMapInstanceKey & CloudMapInstanceUpdateParams;
  UpdateParams: CloudMapInstanceUpdateParams;
  ReadResult: {};
};

const cloudMapInstance = resource<CloudMapInstanceSchema>({
  type: "aws/servicediscovery/CloudMapInstance",
  provider: "@notation/aws/resources/servicediscovery",
  deletes: "DNS records and health check of the instance",
  untested: true,
  requireCreateResult: true,
  readLagsCreate: true,
  blocksDeleteOf: [CloudMapService.type],
});

/**
 * Untested. Replacement is disabled. An address that clients of a Cloud Map
 * service find. Deploy refuses an ID that is already registered. If someone
 * else registers it between the read and the create, deploy overwrites it.
 *
 * Follows the blueprint `aws/servicediscovery/instance` at version 1.0.0.
 */
export const CloudMapInstance = cloudMapInstance
  .defineSchema({
    ServiceId: {
      propertyType: "param",
      presence: "required",
      immutable: true,
      primaryKey: true,
      value: ownId("service"),
    },
    /** An ID that is unique in the service. DNS can show it. */
    InstanceId: {
      propertyType: "param",
      presence: "required",
      immutable: true,
      secondaryKey: true,
      value: v.pipe(
        v.string(),
        v.regex(
          /^[0-9a-zA-Z_/:.@-]{1,64}$/,
          "Expected 1 to 64 letters, digits and _ / : . @ -",
        ),
      ),
    },
    Attributes: {
      propertyType: "param",
      presence: "required",
      value: v.pipe(
        v.record(
          v.pipe(v.string(), v.minLength(1), v.maxLength(255)),
          v.pipe(v.string(), v.maxLength(1024)),
        ),
        v.minEntries(1, "Expected at least one attribute"),
        v.check(
          (attributes) =>
            Object.entries(attributes).flat().join("").length <= 5000,
          "Expected at most 5000 characters in all keys and values together",
        ),
      ),
    },
  } as const)
  .defineOperations({
    create: async (params, context) => {
      const { InstanceId } = params;
      const taken = `The service ${params.ServiceId} already has the instance ${InstanceId}, and Notation can't confirm that this deployment registered it. An interrupted deploy can have done it. If nothing else manages it, deregister it and deploy again. Otherwise, choose another InstanceId.`;
      // Cloud Map would overwrite the other instance. After a lost answer, the
      // instance can be the one that this create made.
      if (!isStarted(context) && !isAnswerLost(context)) {
        if (await orMissing(describe(params))) throw new Error(taken);
      }
      await createWithOperation(
        `the instance ${InstanceId}`,
        context,
        (CreatorRequestId) => register(params, CreatorRequestId),
        taken,
      );
    },

    read: async (key, _context, params) => ({
      ServiceId: key.ServiceId,
      InstanceId: key.InstanceId,
      Attributes: observedAttributes(await describe(key), params?.Attributes),
    }),

    update: (key, _patch, { Attributes }, _state, context) =>
      changeWithOperation(
        `the update of the instance ${key.InstanceId}`,
        context,
        () =>
          change(() =>
            register({
              ServiceId: key.ServiceId,
              InstanceId: key.InstanceId,
              Attributes,
            }),
          ),
      ),

    delete: (key, _state, context) => deregister(key, context),

    rejectChange: (_previous, _desired, { replace }) =>
      replace
        ? "Replacing this instance would delete its DNS records. Declare the new instance with another ID, deploy, then remove this one."
        : undefined,
  });

export type CloudMapInstanceInstance = InstanceType<typeof CloudMapInstance>;

type Params = CloudMapInstanceKey & CloudMapInstanceUpdateParams;

const register = (params: Params, CreatorRequestId?: string) =>
  cloudMapClient().registerInstance({
    ServiceId: params.ServiceId,
    InstanceId: params.InstanceId,
    Attributes: params.Attributes,
    CreatorRequestId,
  });

async function describe({
  ServiceId,
  InstanceId,
}: CloudMapInstanceKey): Promise<Record<string, string>> {
  const { Instance } = await read(NAME, () =>
    cloudMapClient().getInstance({ ServiceId, InstanceId }),
  );
  if (!Instance) throw new ResourceNotFoundError(`${NAME} was not found`);
  return Instance.Attributes ?? {};
}

/**
 * Returns the live attributes. The initial health counts only when the instance
 * is registered, so this returns that of the config. Cloud Map looks up the
 * address of an EC2 instance and adds it, so this leaves it out.
 */
function observedAttributes(
  live: Record<string, string>,
  wanted: Record<string, string> | undefined,
): Record<string, string> {
  if (!wanted) return live;
  const observed = { ...live };
  delete observed[INIT_HEALTH];
  if (wanted[INIT_HEALTH] !== undefined) {
    observed[INIT_HEALTH] = wanted[INIT_HEALTH];
  }
  if (wanted[EC2_INSTANCE] !== undefined && wanted[IPV4] === undefined) {
    delete observed[IPV4];
  }
  return observed;
}

const deregister = (
  { ServiceId, InstanceId }: CloudMapInstanceKey,
  context: ResourceOperationContext | undefined,
): Promise<void> =>
  changeWithOperation(`the delete of the instance ${InstanceId}`, context, () =>
    remove(
      () => cloudMapClient().deregisterInstance({ ServiceId, InstanceId }),
      "Cloud Map says that the instance is in use. Try again later.",
    ),
  );
