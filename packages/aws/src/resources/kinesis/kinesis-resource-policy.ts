// Checking level: untested
import * as v from "valibot";
import { resource, ResourceNotFoundError } from "@notation/resource";
import { matchError, type ErrorEntry } from "@notation/blueprints-core";
import {
  mapToStandardCreateError,
  mapToStandardError,
} from "src/resources/utils/errors";
import {
  observedPolicy,
  parsePolicy,
  policyDocument,
  type PolicyDocument,
} from "src/resources/utils/policy-document";
import { kinesisClient } from "./client";
import { KinesisStream } from "./kinesis-stream";
import { KinesisStreamConsumer } from "./kinesis-stream-consumer";

export type KinesisResourcePolicyKey = { ResourceARN: string };

export type KinesisResourcePolicyUpdateParams = { Policy: PolicyDocument };

export type KinesisResourcePolicyCreateParams = KinesisResourcePolicyKey &
  KinesisResourcePolicyUpdateParams;

export type KinesisResourcePolicySchema = {
  Key: KinesisResourcePolicyKey;
  CreateParams: KinesisResourcePolicyCreateParams;
  UpdateParams: KinesisResourcePolicyUpdateParams;
  ReadResult: {};
};

const kinesisResourcePolicy = resource<KinesisResourcePolicySchema>({
  type: "aws/kinesis/KinesisResourcePolicy",
  provider: "@notation/aws/resources/kinesis",
  deletes: false,
  untested: true,
  // PutResourcePolicy replaces a policy that exists, whoever wrote it.
  requireCreateResult: true,
  // The blueprint doesn't say how soon a read finds a new policy.
  readLagsCreate: true,
  // The policy belongs to the stream or consumer, and is lost with it.
  blocksDeleteOf: [KinesisStream.type, KinesisStreamConsumer.type],
});

const kinesisResourcePolicySchema = kinesisResourcePolicy.defineSchema({
  /** The ARN of a data stream, a consumer or a queue. */
  ResourceARN: {
    propertyType: "param",
    presence: "required",
    primaryKey: true,
    immutable: true,
    value: v.pipe(
      v.string(),
      v.maxLength(2_048),
      v.regex(
        /^arn:aws.*:kinesis:.*:\d{12}:.*(stream|channel|queue)\/\S+$/,
        "Expected the ARN of a Kinesis data stream, consumer or queue",
      ),
    ),
  },
  /** The whole policy. Kinesis accepts no wildcard as a principal. */
  Policy: {
    propertyType: "param",
    presence: "required",
    value: policyDocument(20_480),
  },
} as const);

/**
 * Untested. Replacement is disabled. The policy of a Kinesis data stream, queue
 * or consumer, which lets other AWS accounts use it. Kinesis keeps one for
 * each. Create fails when there is a policy. Delete succeeds when the policy or
 * what it belongs to is already gone.
 *
 * Follows the blueprint `aws/kinesis/resource-policy` at version 1.0.0.
 */
export const KinesisResourcePolicy =
  kinesisResourcePolicySchema.defineOperations({
    // Kinesis has no conditional write for a policy. A policy that someone
    // writes between the read and the put is lost.
    create: async (params) => {
      if (await getPolicy(params.ResourceARN)) {
        throw new Error(
          `${params.ResourceARN} already has a policy, and Notation can't confirm that this deployment created it. Kinesis keeps one for each resource. If you changed the ID of the resource in your code, change it back. Otherwise, copy the statements that you need into your code, delete the policy in Kinesis and deploy again.`,
        );
      }
      await putPolicy(params, mapToStandardCreateError);
    },

    read: async ({ ResourceARN }, _context, params) => {
      const live = await getPolicy(ResourceARN);
      if (!live) {
        throw new ResourceNotFoundError("KinesisResourcePolicy was not found");
      }
      return { ResourceARN, Policy: observedPolicy(live, params?.Policy) };
    },

    update: async (key, _patch, params) => {
      await putPolicy({ ...params, ...key }, mapToStandardError);
    },

    delete: async ({ ResourceARN }) => {
      const kinesis = kinesisClient();
      try {
        await kinesis.deleteResourcePolicy({ ResourceARN });
      } catch (error) {
        const known = busyAsRetry(
          matchError(error, kinesis.deleteResourcePolicy),
        );
        if (known?.kind === "not found") return;
        throw mapToStandardError(error, { known });
      }
    },
  });

export type KinesisResourcePolicyInstance = InstanceType<
  typeof KinesisResourcePolicy
>;

/** Kinesis refuses a change while it creates or changes the stream. */
const busyAsRetry = (known: ErrorEntry | undefined): ErrorEntry | undefined =>
  known?.code === "ResourceInUseException"
    ? { ...known, kind: "retry" }
    : known;

/**
 * Returns undefined when there is no policy, or nothing with the ARN. The
 * blueprint doesn't say whether Kinesis answers with an error or with an empty
 * document when there is no policy, so both count.
 */
async function getPolicy(
  ResourceARN: string,
): Promise<PolicyDocument | undefined> {
  const kinesis = kinesisClient();
  try {
    const { Policy } = await kinesis.getResourcePolicy({ ResourceARN });
    return parsePolicy(Policy);
  } catch (error) {
    const known = matchError(error, kinesis.getResourcePolicy);
    if (known?.kind === "not found") return undefined;
    throw mapToStandardError(error, { known });
  }
}

async function putPolicy(
  { ResourceARN, Policy }: KinesisResourcePolicyCreateParams,
  map: typeof mapToStandardError,
): Promise<void> {
  const kinesis = kinesisClient();
  try {
    await kinesis.putResourcePolicy({
      ResourceARN,
      Policy: JSON.stringify(Policy),
    });
  } catch (error) {
    throw map(error, {
      known: busyAsRetry(matchError(error, kinesis.putResourcePolicy)),
    });
  }
}
