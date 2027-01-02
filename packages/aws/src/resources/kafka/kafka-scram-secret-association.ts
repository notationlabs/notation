// Checking level: untested
import * as v from "valibot";
import {
  resource,
  ResourceCreationUnknownError,
  ResourceNotFoundError,
  sameValue,
} from "@notation/resource";
import { matchError } from "@notation/blueprints-core";
import {
  awsCallMayHaveTakenEffect,
  mapToStandardError,
} from "src/resources/utils/errors";
import { keepContext, waiting } from "src/resources/utils/wait";
import { kafkaClient } from "./client";
import { KafkaCluster } from "./kafka-cluster";
import { clusterArn, messageOf } from "./shared";

export type KafkaScramSecretAssociationSchema = {
  Key: { ClusterArn: string };
  CreateParams: { ClusterArn: string; SecretArnList: string[] };
  UpdateParams: { SecretArnList: string[] };
  ReadResult: {};
};

const kafkaScramSecretAssociation = resource<KafkaScramSecretAssociationSchema>(
  {
    type: "aws/kafka/KafkaScramSecretAssociation",
    provider: "@notation/aws/resources/kafka",
    deletes: false,
    untested: true,
    requireCreateResult: true,
    // The association belongs to the cluster, and is lost with it.
    blocksDeleteOf: [KafkaCluster.type],
  },
);

/**
 * Untested. Replacement is disabled. All the Secrets Manager secrets whose
 * users can sign in to an MSK cluster with SASL/SCRAM. Create fails when the
 * cluster has a secret already. Deploy takes away the access of a secret that
 * someone else adds.
 *
 * Follows the blueprint `aws/kafka/scram-secret-association` at version 1.0.0.
 */
export const KafkaScramSecretAssociation = kafkaScramSecretAssociation
  .defineSchema({
    ClusterArn: {
      propertyType: "param",
      presence: "required",
      primaryKey: true,
      immutable: true,
      value: clusterArn,
    },
    /** The ARN of each secret. Its name must start with `AmazonMSK_`. */
    SecretArnList: {
      propertyType: "param",
      presence: "required",
      value: v.pipe(
        v.array(
          v.pipe(
            v.string(),
            v.regex(
              /^arn:[^:]+:secretsmanager:[^:]+:\d{12}:secret:AmazonMSK_.+$/,
              "Expected the ARN of a secret whose name starts with AmazonMSK_",
            ),
          ),
        ),
        v.minLength(1),
        v.maxLength(1000),
        v.check(
          (arns) => new Set(arns).size === arns.length,
          "Expected each secret once",
        ),
      ),
    },
  } as const)
  .defineOperations({
    create: async ({ ClusterArn, SecretArnList }, context) =>
      keepContext(context, async () => {
        const live = (await listSecrets(ClusterArn)) ?? [];
        // The context says that an earlier attempt of this create began.
        if (!context?.started && live.length > 0) {
          throw new Error(
            `The cluster ${ClusterArn} already has ${live.length} SCRAM secrets, and Notation can't confirm that this deployment associated them. Disassociate them in MSK, or manage them there.`,
          );
        }
        try {
          await associate(
            ClusterArn,
            SecretArnList.filter((arn) => !live.includes(arn)),
          );
        } catch (error) {
          if (
            matchError(error)?.kind === "retry" ||
            awsCallMayHaveTakenEffect(error)
          ) {
            throw waiting(
              `MSK to associate the SCRAM secrets of ${ClusterArn}`,
              context,
              { started: true },
            );
          }
          throw await undoCreate(ClusterArn, SecretArnList, error);
        }
      }),

    // The list has no order.
    read: async ({ ClusterArn }, _context, params) => {
      const live = await listSecrets(ClusterArn);
      if (!live || live.length === 0) {
        throw new ResourceNotFoundError(
          "KafkaScramSecretAssociation was not found",
        );
      }
      const sent = params?.SecretArnList;
      return {
        ClusterArn,
        SecretArnList:
          sent && sameValue([...sent].sort(), [...live].sort()) ? sent : live,
      };
    },

    // New secrets come first, so that clients can move to them.
    update: async ({ ClusterArn }, _patch, { SecretArnList }) => {
      const live = (await listSecrets(ClusterArn)) ?? [];
      try {
        await associate(
          ClusterArn,
          SecretArnList.filter((arn) => !live.includes(arn)),
        );
        await disassociate(
          ClusterArn,
          live.filter((arn) => !SecretArnList.includes(arn)),
        );
      } catch (error) {
        throw mapToStandardError(error);
      }
    },

    // A secret that someone else added stays.
    delete: async ({ ClusterArn }, { SecretArnList }) => {
      const live = (await listSecrets(ClusterArn)) ?? [];
      try {
        await disassociate(
          ClusterArn,
          live.filter((arn) => SecretArnList.includes(arn)),
        );
      } catch (error) {
        if (matchError(error)?.kind === "not found") return;
        throw mapToStandardError(error);
      }
    },
  });

export type KafkaScramSecretAssociationInstance = InstanceType<
  typeof KafkaScramSecretAssociation
>;

/** The most secrets that one call takes. */
const SECRETS_PER_CALL = 10;

/** Returns undefined when the cluster doesn't exist. */
async function listSecrets(ClusterArn: string): Promise<string[] | undefined> {
  const kafka = kafkaClient();
  const found: string[] = [];
  const tokens = new Set<string>();
  let NextToken: string | undefined;
  do {
    let page;
    try {
      page = await kafka.listScramSecrets({ ClusterArn, NextToken });
    } catch (error) {
      const known = matchError(error, kafka.listScramSecrets);
      if (known?.kind === "not found") return undefined;
      throw mapToStandardError(error, { known });
    }
    found.push(...(page.SecretArnList ?? []));
    NextToken = page.NextToken || undefined;
    if (NextToken && tokens.has(NextToken)) {
      throw new Error("The list of SCRAM secrets returned the same page again");
    }
    if (NextToken) tokens.add(NextToken);
  } while (NextToken);
  return found;
}

const associate = (ClusterArn: string, arns: string[]) =>
  inBatches("associate", arns, (SecretArnList) =>
    kafkaClient().batchAssociateScramSecret({ ClusterArn, SecretArnList }),
  );

const disassociate = (ClusterArn: string, arns: string[]) =>
  inBatches("disassociate", arns, (SecretArnList) =>
    kafkaClient().batchDisassociateScramSecret({ ClusterArn, SecretArnList }),
  );

/** Throws if MSK lists a secret as failed, which it does without an error. */
async function inBatches(
  action: string,
  arns: string[],
  send: (arns: string[]) => Promise<{
    UnprocessedScramSecrets?: Array<{
      SecretArn?: string;
      ErrorCode?: string;
      ErrorMessage?: string;
    }>;
  }>,
): Promise<void> {
  const failed: string[] = [];
  for (let i = 0; i < arns.length; i += SECRETS_PER_CALL) {
    const output = await send(arns.slice(i, i + SECRETS_PER_CALL));
    for (const entry of output.UnprocessedScramSecrets ?? []) {
      failed.push(
        `${entry.SecretArn} (${entry.ErrorCode}: ${entry.ErrorMessage})`,
      );
    }
  }
  if (failed.length > 0) {
    throw new Error(`MSK didn't ${action} ${failed.join(", ")}`);
  }
}

/**
 * Disassociates the secrets that this create associated, and returns the error
 * to throw. The next deploy couldn't tell who associated them.
 */
async function undoCreate(
  ClusterArn: string,
  wanted: string[],
  error: unknown,
): Promise<Error> {
  try {
    const live = (await listSecrets(ClusterArn)) ?? [];
    await disassociate(
      ClusterArn,
      live.filter((arn) => wanted.includes(arn)),
    );
  } catch {
    return new ResourceCreationUnknownError(
      `Only a part of the SCRAM secrets of ${ClusterArn} was associated: ${messageOf(error)} The next deploy can't confirm that it owns them. Disassociate them in MSK before you deploy again.`,
      { cause: error },
    );
  }
  return new Error(
    `The SCRAM secrets of ${ClusterArn} were not associated: ${messageOf(error)}`,
    { cause: error },
  );
}
