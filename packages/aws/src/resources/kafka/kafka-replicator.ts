// Checking level: untested
import * as v from "valibot";
import {
  containsUnknownAfterApply,
  resource,
  ResourceNotFoundError,
  sameValue,
  type ResourceOperationContext,
} from "@notation/resource";
import { matchError } from "@notation/blueprints-core";
import type {
  CreateReplicatorInput,
  DescribeReplicatorOutput,
  UpdateReplicationInfoInput,
} from "@notation/blueprints-aws-kafka";
import { change, orMissing, readOrMissing } from "src/resources/utils/calls";
import {
  mapToStandardCreateError,
  mapToStandardError,
} from "src/resources/utils/errors";
import { exactlyOne } from "src/resources/utils/exactly-one";
import { optionalPackage } from "src/resources/utils/optional-package";
import { removedMember } from "src/resources/utils/removed-member";
import { observedSettings, settingsToSend } from "src/resources/utils/settings";
import {
  replaceTags,
  tagMap,
  tagsOfMap,
  type Tags,
} from "src/resources/utils/tags";
import { keepContext } from "src/resources/utils/wait";
import { waitingLong } from "src/resources/utils/wait-long";
import { kafkaClient } from "./client";
import { clusterArn, messageOf } from "./shared";

const values = (
  await optionalPackage(
    "kafka",
    () => import("@notation/blueprints-aws-kafka/replicator"),
  )
).values;

const secretArn = v.pipe(
  v.string(),
  v.regex(
    /^arn:[^:]+:secretsmanager:/,
    "Expected the ARN of a secret in Secrets Manager, and not the secret itself",
  ),
);

const assertion = v.strictObject({
  Audience: v.string(),
  SigningAlgorithm: v.picklist(
    values[
      "KafkaClusters[].ClientAuthentication.SaslOAuthBearer.IamJwtBearer.SigningAlgorithm"
    ],
  ),
  TokenRequestSecretArn: v.optional(secretArn),
});

const kafkaCluster = v.pipe(
  v.strictObject({
    AmazonMskCluster: v.optional(v.strictObject({ MskClusterArn: clusterArn })),
    ApacheKafkaCluster: v.optional(
      v.strictObject({
        ApacheKafkaClusterId: v.string(),
        BootstrapBrokerString: v.string(),
      }),
    ),
    VpcConfig: v.optional(
      v.strictObject({
        SubnetIds: v.pipe(v.array(v.string()), v.minLength(1)),
        SecurityGroupIds: v.optional(v.array(v.string())),
      }),
    ),
    /** How MSK signs in to an Apache Kafka cluster. */
    ClientAuthentication: v.optional(
      v.pipe(
        v.strictObject({
          SaslScram: v.optional(
            v.strictObject({
              Mechanism: v.picklist(
                values[
                  "KafkaClusters[].ClientAuthentication.SaslScram.Mechanism"
                ],
              ),
              SecretArn: secretArn,
            }),
          ),
          MTLS: v.optional(v.strictObject({ SecretArn: secretArn })),
          SaslOAuthBearer: v.optional(
            v.strictObject({
              TokenEndpointUrl: v.pipe(
                v.string(),
                v.regex(
                  /^https:\/\/[^/?#@]+(\/[^?#]*)?$/,
                  "Expected an HTTPS URL without credentials or a query, because Notation stores it as plain text",
                ),
              ),
              ClientCredentials: v.optional(
                v.strictObject({ TokenRequestSecretArn: secretArn }),
              ),
              IamJwtBearer: v.optional(assertion),
              ClientCredentialsAssertion: v.optional(assertion),
              TokenEndpointAuthenticationMethod: v.picklist(
                values[
                  "KafkaClusters[].ClientAuthentication.SaslOAuthBearer.TokenEndpointAuthenticationMethod"
                ],
              ),
              Scope: v.optional(v.string()),
              TokenEndpointTlsCertificateArn: v.optional(secretArn),
            }),
          ),
        }),
        exactlyOne("SaslScram", "MTLS", "SaslOAuthBearer"),
      ),
    ),
    EncryptionInTransit: v.optional(
      v.strictObject({
        EncryptionType: v.picklist(
          values["KafkaClusters[].EncryptionInTransit.EncryptionType"],
        ),
        /** The public certificate of the authority, not a private key. */
        RootCaCertificate: v.optional(
          v.pipe(
            v.string(),
            v.check(
              (text) => !text.includes("PRIVATE KEY"),
              "Expected a certificate without a private key",
            ),
          ),
        ),
      }),
    ),
  }),
  exactlyOne("AmazonMskCluster", "ApacheKafkaCluster"),
);

const patterns = (maxLength: number) =>
  v.array(v.pipe(v.string(), v.maxLength(maxLength)));

const flow = v.pipe(
  v.strictObject({
    SourceKafkaClusterArn: v.optional(clusterArn),
    SourceKafkaClusterId: v.optional(v.string()),
    TargetKafkaClusterArn: v.optional(clusterArn),
    TargetKafkaClusterId: v.optional(v.string()),
    /** Used only when MSK creates the replicator. */
    TargetCompressionType: v.picklist(
      values["ReplicationInfoList[].TargetCompressionType"],
    ),
    TopicReplication: v.strictObject({
      /** Regular expressions. */
      TopicsToReplicate: v.pipe(patterns(249), v.minLength(1)),
      /** Regular expressions. */
      TopicsToExclude: patterns(249),
      CopyTopicConfigurations: v.boolean(),
      CopyAccessControlListsForTopics: v.boolean(),
      DetectAndCopyNewTopics: v.boolean(),
      /** Used only when MSK creates the replicator. `LATEST` by default. */
      StartingPosition: v.optional(
        v.strictObject({
          Type: v.picklist(
            values[
              "ReplicationInfoList[].TopicReplication.StartingPosition.Type"
            ],
          ),
        }),
      ),
      /** Used only when MSK creates the replicator. */
      TopicNameConfiguration: v.optional(
        v.strictObject({
          Type: v.picklist(
            values[
              "ReplicationInfoList[].TopicReplication.TopicNameConfiguration.Type"
            ],
          ),
        }),
      ),
    }),
    ConsumerGroupReplication: v.strictObject({
      /** Regular expressions. */
      ConsumerGroupsToReplicate: patterns(256),
      /** Regular expressions. */
      ConsumerGroupsToExclude: patterns(256),
      DetectAndCopyNewConsumerGroups: v.boolean(),
      SynchroniseConsumerGroupOffsets: v.boolean(),
      /** Used only when MSK creates the replicator. */
      ConsumerGroupOffsetSyncMode: v.optional(
        v.picklist(
          values[
            "ReplicationInfoList[].ConsumerGroupReplication.ConsumerGroupOffsetSyncMode"
          ],
        ),
      ),
    }),
  }),
  exactlyOne("SourceKafkaClusterArn", "SourceKafkaClusterId"),
  exactlyOne("TargetKafkaClusterArn", "TargetKafkaClusterId"),
);

const logDelivery = v.strictObject({
  ReplicatorLogDelivery: v.strictObject({
    CloudWatchLogs: v.optional(
      v.strictObject({
        Enabled: v.boolean(),
        LogGroup: v.optional(v.string()),
      }),
    ),
    Firehose: v.optional(
      v.strictObject({
        Enabled: v.boolean(),
        DeliveryStream: v.optional(v.string()),
      }),
    ),
    S3: v.optional(
      v.strictObject({
        Enabled: v.boolean(),
        Bucket: v.optional(v.string()),
        Prefix: v.optional(v.string()),
      }),
    ),
  }),
});

type Flow = v.InferOutput<typeof flow>;
type LogDelivery = v.InferOutput<typeof logDelivery>;

export type KafkaReplicatorKey = { ReplicatorArn: string };

export type KafkaReplicatorUpdateParams = {
  ReplicationInfoList: Flow[];
  LogDelivery?: LogDelivery;
  Tags?: Tags;
};

export type KafkaReplicatorCreateParams = KafkaReplicatorUpdateParams & {
  ReplicatorName: string;
  Description?: string;
  KafkaClusters: v.InferOutput<typeof kafkaCluster>[];
  ServiceExecutionRoleArn: string;
};

export type KafkaReplicatorSchema = {
  Key: KafkaReplicatorKey;
  CreateParams: KafkaReplicatorCreateParams;
  UpdateParams: KafkaReplicatorUpdateParams;
  ReadResult: {};
};

const kafkaReplicator = resource<KafkaReplicatorSchema>({
  type: "aws/kafka/KafkaReplicator",
  provider: "@notation/aws/resources/kafka",
  deletes: "position of the replication",
  untested: true,
  // AWS doesn't document how soon a read finds a new replicator.
  readLagsCreate: true,
  // The network interfaces of the replicator use these.
  blocksDeleteOf: ["aws/ec2/EC2Subnet", "aws/ec2/EC2SecurityGroup"],
});

const kafkaReplicatorSchema = kafkaReplicator.defineSchema({
  ReplicatorArn: {
    propertyType: "computed",
    presence: "required",
    primaryKey: true,
    value: v.string(),
  },
  ReplicatorName: {
    propertyType: "param",
    presence: "required",
    immutable: true,
    value: v.pipe(
      v.string(),
      v.maxLength(128),
      v.regex(
        /^[0-9A-Za-z][0-9A-Za-z-]*$/,
        "Expected letters, digits and hyphens, starting with a letter or a digit",
      ),
    ),
  },
  Description: {
    propertyType: "param",
    presence: "optional",
    immutable: true,
    value: v.pipe(v.string(), v.maxLength(1024)),
  },
  /** The clusters of the replication, with the network that reaches each one. */
  KafkaClusters: {
    propertyType: "param",
    presence: "required",
    immutable: true,
    value: v.pipe(v.array(kafkaCluster), v.minLength(2)),
  },
  /** The role that reads the source and writes to the target. */
  ServiceExecutionRoleArn: {
    propertyType: "param",
    presence: "required",
    immutable: true,
    value: v.pipe(
      v.string(),
      v.regex(
        /^arn:[^:]+:iam::\d{12}:role\//,
        "Expected the ARN of an IAM role",
      ),
    ),
  },
  /**
   * What is copied from a source to a target. Deploy can change the topics and
   * the consumer groups, but not the clusters.
   */
  ReplicationInfoList: {
    propertyType: "param",
    presence: "required",
    value: v.pipe(
      v.array(flow),
      v.minLength(1),
      v.check(
        (list) => new Set(list.map(nameOf)).size === list.length,
        "Expected each source and target once",
      ),
    ),
  },
  /** Where MSK writes the logs of the replicator. */
  LogDelivery: {
    propertyType: "param",
    presence: "optional",
    value: logDelivery,
  },
  Tags: {
    propertyType: "param",
    presence: "optional",
    value: v.record(v.string(), v.string()),
    default: {},
  },
} as const);

/**
 * Untested. Replacement is disabled. A replicator, which copies topics and
 * consumer groups from a Kafka cluster to an Amazon MSK cluster. Create fails
 * when MSK reports a conflict, and deploy doesn't take over a replicator.
 *
 * Follows the blueprint `aws/kafka/replicator` at version 1.0.0.
 */
export const KafkaReplicator = kafkaReplicatorSchema.defineOperations({
  create: async (params) => {
    checkFlows(params);
    const kafka = kafkaClient();
    let ReplicatorArn: string | undefined;
    try {
      ({ ReplicatorArn } = await kafka.createReplicator(createRequest(params)));
    } catch (error) {
      const known = matchError(error, kafka.createReplicator);
      if (known?.code === "ConflictException") {
        throw new Error(
          `MSK refused to create the replicator ${params.ReplicatorName}: ${messageOf(error)} Notation doesn't take over a replicator that has the name. Choose another name, or delete the replicator if it is yours.`,
          { cause: error },
        );
      }
      throw mapToStandardCreateError(error, { known });
    }
    if (!ReplicatorArn) {
      throw new Error(
        `MSK returned no ARN for the replicator ${params.ReplicatorName}. Check the MSK console before you deploy again.`,
      );
    }
    return { ReplicatorArn };
  },

  // The params that can't change are left out.
  read: async ({ ReplicatorArn }, context, params) => {
    const live = await readReplicator(ReplicatorArn);
    checkReplicator(live, context);
    return {
      ReplicatorArn,
      ...(params && { ReplicationInfoList: observedFlows(live, params) }),
      ...observedLogs(live, params),
      Tags: tagsOfMap(live.Tags),
    };
  },

  update: async ({ ReplicatorArn }, patch, params, _state, context) =>
    keepContext(context, async () => {
      checkFlows(params);
      const live = await readReplicator(ReplicatorArn);
      checkReplicator(live, context);
      const made = (context?.made ?? []) as string[];
      const next = updates(live, patch, params).find(
        ([name]) => !made.includes(name),
      );
      if (next) {
        const [name, request] = next;
        if (!live.CurrentVersion) {
          throw new Error(
            `MSK returned no CurrentVersion for the replicator ${live.ReplicatorName}, which an update needs.`,
          );
        }
        const { CurrentVersion } = live;
        await change(() =>
          kafkaClient().updateReplicationInfo({
            ReplicatorArn,
            CurrentVersion,
            ...request,
          }),
        );
        // MSK makes one update at a time.
        throw waitingLong(
          `MSK to update ${name} of the replicator ${live.ReplicatorName}`,
          context,
          { made: [...made, name] },
        );
      }
      if (!("Tags" in patch)) return;
      await change(() =>
        replaceTags(tagsOfMap(live.Tags), params.Tags ?? {}, {
          untag: (TagKeys) =>
            kafkaClient().untagResource({
              ResourceArn: ReplicatorArn,
              TagKeys,
            }),
          tag: (Tags) =>
            kafkaClient().tagResource({ ResourceArn: ReplicatorArn, Tags }),
        }),
      );
    }),

  delete: async ({ ReplicatorArn }, _state, context) =>
    keepContext(context, async () => {
      const live = await orMissing(readReplicator(ReplicatorArn));
      if (!live) return;
      const waitForDelete = () =>
        waitingLong(
          `MSK to delete the replicator ${live.ReplicatorName}`,
          context,
          {
            deleting: true,
          },
        );
      if (context?.deleting || live.ReplicatorState === "DELETING") {
        throw waitForDelete();
      }
      if (live.ReplicatorState !== "FAILED") checkReplicator(live, context);
      const kafka = kafkaClient();
      try {
        await kafka.deleteReplicator({
          ReplicatorArn,
          CurrentVersion: live.CurrentVersion,
        });
      } catch (error) {
        const known = matchError(error, kafka.deleteReplicator);
        if (known?.kind === "not found") return;
        throw mapToStandardError(error, { known });
      }
      throw waitForDelete();
    }),

  rejectChange: (previous, desired, { replace }) => {
    if (replace) {
      return "Replacing this KafkaReplicator would lose its position. The new one starts at its StartingPosition. With LATEST, the default, it skips the messages in between.";
    }
    if (!desired) return undefined;
    const removed = removedMember(
      previous.LogDelivery,
      desired.LogDelivery,
      "LogDelivery",
    );
    if (removed) {
      return `MSK might keep ${removed} when your code leaves it out. Set ${removed} to the value that you want instead of removing it. Enabled: false turns a destination off.`;
    }
    const before = previous.ReplicationInfoList;
    const after = desired.ReplicationInfoList;
    if (!before || containsUnknownAfterApply([before, after])) return undefined;
    if (
      !sameValue(
        before.map(fixedPart).sort(byText),
        after.map(fixedPart).sort(byText),
      )
    ) {
      return "MSK uses the clusters, TargetCompressionType, StartingPosition, TopicNameConfiguration and ConsumerGroupOffsetSyncMode of ReplicationInfoList only when it creates the replicator. Set them back, or declare another replicator with its own ID and name.";
    }
    return undefined;
  },
});

export type KafkaReplicatorInstance = InstanceType<typeof KafkaReplicator>;

type Params = KafkaReplicatorCreateParams;
type Live = Partial<DescribeReplicatorOutput>;
type LiveFlow = DescribeReplicatorOutput["ReplicationInfoList"][number];
type UpdateRequest = Omit<
  UpdateReplicationInfoInput,
  "ReplicatorArn" | "CurrentVersion"
>;

const sourceOf = (flow: Flow) =>
  flow.SourceKafkaClusterArn ?? flow.SourceKafkaClusterId;
const targetOf = (flow: Flow) =>
  flow.TargetKafkaClusterArn ?? flow.TargetKafkaClusterId;

function nameOf(flow: Flow): string {
  return `${sourceOf(flow)} to ${targetOf(flow)}`;
}

const byText = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

/** The members of a flow that only the create can set, as text. */
const fixedPart = (flow: Flow) =>
  JSON.stringify([
    nameOf(flow),
    flow.TargetCompressionType,
    flow.TopicReplication.StartingPosition?.Type ?? null,
    flow.TopicReplication.TopicNameConfiguration?.Type ?? null,
    flow.ConsumerGroupReplication.ConsumerGroupOffsetSyncMode ?? null,
  ]);

const idOf = (cluster: {
  AmazonMskCluster?: { MskClusterArn: string };
  ApacheKafkaCluster?: { ApacheKafkaClusterId: string };
}) =>
  cluster.AmazonMskCluster?.MskClusterArn ??
  cluster.ApacheKafkaCluster?.ApacheKafkaClusterId;

/** Checks that each flow is between two of the clusters. */
function checkFlows({ KafkaClusters, ReplicationInfoList }: Params): void {
  const ids = KafkaClusters.map(idOf);
  for (const flow of ReplicationInfoList) {
    for (const id of [sourceOf(flow), targetOf(flow)]) {
      if (ids.includes(id)) continue;
      throw new Error(
        `ReplicationInfoList uses the cluster ${id}, which KafkaClusters doesn't have.`,
      );
    }
  }
}

const createRequest = (params: Params): CreateReplicatorInput =>
  ({
    ReplicatorName: params.ReplicatorName,
    Description: params.Description,
    KafkaClusters: params.KafkaClusters,
    ServiceExecutionRoleArn: params.ServiceExecutionRoleArn,
    ReplicationInfoList: params.ReplicationInfoList,
    LogDelivery: params.LogDelivery,
    Tags: tagMap(params.Tags),
  }) as CreateReplicatorInput;

async function readReplicator(ReplicatorArn: string): Promise<Live> {
  const live = await readOrMissing<Live>("KafkaReplicator", () =>
    kafkaClient().describeReplicator({ ReplicatorArn }),
  );
  if (!live.ReplicatorArn) {
    throw new ResourceNotFoundError("KafkaReplicator was not found");
  }
  return live;
}

/** Throws if the replicator failed, and waits while it changes. */
function checkReplicator(
  live: Live,
  context: ResourceOperationContext | undefined,
): void {
  if (live.ReplicatorState === "FAILED") {
    const { Code, Message } = live.StateInfo ?? {};
    throw new Error(
      `The MSK replicator ${live.ReplicatorName} has the state FAILED. ${[Code ?? "MSK gives no reason", Message].filter(Boolean).join(": ")}. Check it in the MSK console before you deploy again. MSK can delete a failed replicator.`,
    );
  }
  if (live.ReplicatorState !== "RUNNING") {
    throw waitingLong(
      `the replicator ${live.ReplicatorName}, which is ${live.ReplicatorState}`,
      context,
    );
  }
}

/** Finds the live flow. MSK names its clusters only by their aliases. */
function findFlow(live: Live, wanted: Flow): LiveFlow | undefined {
  const aliasOf = (id: string | undefined) =>
    live.KafkaClusters?.find((cluster) => idOf(cluster) === id)
      ?.KafkaClusterAlias;
  const source = aliasOf(sourceOf(wanted));
  const target = aliasOf(targetOf(wanted));
  const flows = live.ReplicationInfoList ?? [];
  if (source === undefined || target === undefined) {
    return flows.length === 1 ? flows[0] : undefined;
  }
  return flows.find(
    (flow) =>
      flow.SourceKafkaClusterAlias === source &&
      flow.TargetKafkaClusterAlias === target,
  );
}

const TOPICS = [
  "TopicsToReplicate",
  "TopicsToExclude",
  "CopyTopicConfigurations",
  "CopyAccessControlListsForTopics",
  "DetectAndCopyNewTopics",
] as const;

const GROUPS = [
  "ConsumerGroupsToReplicate",
  "ConsumerGroupsToExclude",
  "DetectAndCopyNewConsumerGroups",
  "SynchroniseConsumerGroupOffsets",
] as const;

/**
 * Returns the flows of the config with the live values of what can change. A
 * live flow that the config doesn't have can't be changed, so it is left out.
 */
function observedFlows(live: Live, params: Partial<Params>): Flow[] {
  return (params.ReplicationInfoList ?? []).flatMap((wanted) => {
    const found = findFlow(live, wanted);
    if (!found) return [];
    return [
      {
        ...wanted,
        TopicReplication: {
          ...wanted.TopicReplication,
          ...observedSettings<Flow["TopicReplication"]>(
            TOPICS,
            (found.TopicReplication ?? {}) as Flow["TopicReplication"],
            wanted.TopicReplication,
          ),
        },
        ConsumerGroupReplication: {
          ...wanted.ConsumerGroupReplication,
          ...observedSettings<Flow["ConsumerGroupReplication"]>(
            GROUPS,
            (found.ConsumerGroupReplication ??
              {}) as Flow["ConsumerGroupReplication"],
            wanted.ConsumerGroupReplication,
          ),
        },
      },
    ];
  });
}

const observedLogs = (live: Live, params: Partial<Params> | undefined) =>
  observedSettings<{ LogDelivery?: LogDelivery }>(
    ["LogDelivery"],
    { LogDelivery: live.LogDelivery as LogDelivery | undefined },
    params,
  );

const only = <T extends object, Name extends keyof T>(
  value: T,
  names: readonly Name[],
) =>
  Object.fromEntries(names.map((name) => [name, value[name]])) as Pick<T, Name>;

/**
 * Returns the updates that the replicator still needs. MSK takes one flow in a
 * call, and the logs in a call of their own.
 */
function updates(
  live: Live,
  patch: object,
  params: Params,
): [string, UpdateRequest][] {
  const list: [string, UpdateRequest][] = [];
  if ("ReplicationInfoList" in patch) {
    const observed = observedFlows(live, params);
    for (const wanted of params.ReplicationInfoList) {
      const name = nameOf(wanted);
      const current = observed.find((flow) => nameOf(flow) === name);
      if (!current) {
        throw new Error(
          `The MSK replicator ${live.ReplicatorName} has no flow from ${name}, and MSK can't add one. Declare another replicator for it.`,
        );
      }
      if (sameValue(current, wanted)) continue;
      list.push([
        `the flow from ${name}`,
        {
          SourceKafkaClusterArn: wanted.SourceKafkaClusterArn,
          SourceKafkaClusterId: wanted.SourceKafkaClusterId,
          TargetKafkaClusterArn: wanted.TargetKafkaClusterArn,
          TargetKafkaClusterId: wanted.TargetKafkaClusterId,
          TopicReplication: only(wanted.TopicReplication, TOPICS),
          ConsumerGroupReplication: only(
            wanted.ConsumerGroupReplication,
            GROUPS,
          ),
        },
      ]);
    }
  }
  const { LogDelivery: logs } = params;
  if (
    "LogDelivery" in patch &&
    logs &&
    !sameValue(logs, observedLogs(live, params).LogDelivery)
  ) {
    // The destinations that the config leaves out keep their live values.
    const sent = settingsToSend<{ LogDelivery?: LogDelivery }>(
      ["LogDelivery"],
      { LogDelivery: live.LogDelivery as LogDelivery | undefined },
      {},
      { LogDelivery: logs },
    );
    list.push(["LogDelivery", sent]);
  }
  return list;
}
