// Checking level: untested
import { resource, ResourceNotFoundError } from "@notation/resource";
import { matchError } from "@notation/blueprints-core";
import {
  samePolicy,
  type BucketPolicyDocument,
} from "src/resources/s3-policy-document";
import {
  mapToStandardCreateError,
  mapToStandardError,
} from "src/resources/utils/errors";
import { resourcePolicy } from "src/resources/utils/resource-policy";
import { kafkaClient } from "./client";
import { KafkaCluster } from "./kafka-cluster";
import { clusterArn } from "./shared";

/** A policy document has the same form as that of an S3 bucket. */
export type KafkaClusterPolicyDocument = BucketPolicyDocument;

export type KafkaClusterPolicySchema = {
  Key: { ClusterArn: string };
  CreateParams: { ClusterArn: string; Policy: KafkaClusterPolicyDocument };
  UpdateParams: { Policy: KafkaClusterPolicyDocument };
  ReadResult: {};
};

const kafkaClusterPolicy = resource<KafkaClusterPolicySchema>({
  type: "aws/kafka/KafkaClusterPolicy",
  provider: "@notation/aws/resources/kafka",
  deletes: false,
  untested: true,
  // PutClusterPolicy might replace a policy that exists, whoever wrote it.
  requireCreateResult: true,
  // The policy belongs to the cluster, and is lost with it.
  blocksDeleteOf: [KafkaCluster.type],
});

/**
 * Untested. Replacement is disabled. The policy of an MSK cluster, which says
 * which other accounts and services can connect to it. Create fails when the
 * cluster has a policy. Someone else's policy is overwritten only if they write
 * it between the read and the write of the create.
 *
 * Follows the blueprint `aws/kafka/cluster-policy` at version 1.0.0.
 */
export const KafkaClusterPolicy = kafkaClusterPolicy
  .defineSchema({
    ClusterArn: {
      propertyType: "param",
      presence: "required",
      primaryKey: true,
      immutable: true,
      value: clusterArn,
    },
    /** The whole policy of the cluster. */
    Policy: {
      propertyType: "param",
      presence: "required",
      value: resourcePolicy(20_480),
    },
  } as const)
  .defineOperations({
    create: async ({ ClusterArn, Policy }) => {
      if (await findPolicy(ClusterArn)) {
        throw new Error(
          `The cluster ${ClusterArn} already has a policy, and Notation can't confirm that this deployment created it. If you changed the ID of the resource in your code, change it back. Otherwise, copy the statements that you need into your code, delete the policy in MSK and deploy again.`,
        );
      }
      const kafka = kafkaClient();
      try {
        await kafka.putClusterPolicy({
          ClusterArn,
          Policy: JSON.stringify(Policy),
        });
      } catch (error) {
        throw mapToStandardCreateError(error, {
          known: matchError(error, kafka.putClusterPolicy),
        });
      }
    },

    // AWS can return a document in another form. The document of config is
    // returned if the cluster has the same policy.
    read: async ({ ClusterArn }, _context, params) => {
      const live = await findPolicy(ClusterArn);
      if (!live) {
        throw new ResourceNotFoundError("KafkaClusterPolicy was not found");
      }
      const sent = params?.Policy;
      return {
        ClusterArn,
        Policy: sent && samePolicy(live.Policy, sent) ? sent : live.Policy,
      };
    },

    update: async ({ ClusterArn }, _patch, { Policy }) => {
      const live = await findPolicy(ClusterArn);
      const kafka = kafkaClient();
      try {
        await kafka.putClusterPolicy({
          ClusterArn,
          // MSK refuses the write if someone changed the policy meanwhile.
          CurrentVersion: live?.CurrentVersion,
          Policy: JSON.stringify(Policy),
        });
      } catch (error) {
        throw mapToStandardError(error, {
          known: matchError(error, kafka.putClusterPolicy),
        });
      }
    },

    delete: async ({ ClusterArn }) => {
      const kafka = kafkaClient();
      try {
        await kafka.deleteClusterPolicy({ ClusterArn });
      } catch (error) {
        const known = matchError(error, kafka.deleteClusterPolicy);
        if (known?.kind === "not found") return;
        throw mapToStandardError(error, { known });
      }
    },
  });

export type KafkaClusterPolicyInstance = InstanceType<
  typeof KafkaClusterPolicy
>;

/** Returns undefined when the cluster has no policy, or doesn't exist. */
async function findPolicy(
  ClusterArn: string,
): Promise<
  | { Policy: KafkaClusterPolicyDocument; CurrentVersion: string | undefined }
  | undefined
> {
  const kafka = kafkaClient();
  let output;
  try {
    output = await kafka.getClusterPolicy({ ClusterArn });
  } catch (error) {
    const known = matchError(error, kafka.getClusterPolicy);
    if (known?.kind === "not found") return undefined;
    throw mapToStandardError(error, { known });
  }
  if (!output.Policy) return undefined;
  const document = JSON.parse(output.Policy);
  return {
    Policy: { ...document, Statement: [document.Statement].flat() },
    CurrentVersion: output.CurrentVersion,
  };
}
