// Checking level: standard
import * as v from "valibot";
import { resource, ResourceNotFoundError } from "@notation/resource";
import { matchError } from "@notation/blueprints-core";
import type { GetTopicAttributesOutput } from "@notation/blueprints-aws-sns";
import {
  values,
  type TopicSignatureVersion,
  type TopicTracingConfig,
} from "@notation/blueprints-aws-sns/topic";
import { awsPartition } from "@notation/utils";
import { region } from "src/resources/config";
import { getAwsAccountId } from "src/resources/context";
import { snsClient } from "src/resources/utils/aws-clients";
import {
  mapToStandardCreateError,
  mapToStandardError,
} from "src/resources/utils/errors";
import { AwsSchema } from "src/resources/utils/types";
import { nameBase } from "src/id";

/** The topic attributes that can be changed after the topic is created. */
type TopicAttributeParams = {
  DisplayName?: string;
  KmsMasterKeyId?: string | null;
  MaximumMessageSize?: number;
  SignatureVersion?: TopicSignatureVersion;
  TracingConfig?: TopicTracingConfig;
  ContentBasedDeduplication?: boolean;
};

type TopicUpdateParams = TopicAttributeParams & {
  Tags?: Record<string, string>;
};

type TopicParams = TopicUpdateParams & {
  Name: string;
  FifoTopic?: boolean;
};

export type TopicSchema = AwsSchema<{
  Key: { Name: string };
  CreateParams: TopicParams;
  UpdateParams: TopicUpdateParams;
  ReadResult: Required<Omit<TopicParams, "FifoTopic">> & { TopicArn: string };
}>;

// What a topic does when it was created without the attribute. No call unsets
// most of these attributes, so deploy sets a removed one back to this value.
const ATTRIBUTE_DEFAULTS = {
  DisplayName: "",
  KmsMasterKeyId: null,
  MaximumMessageSize: 262_144,
  SignatureVersion: "1",
  TracingConfig: "PassThrough",
  ContentBasedDeduplication: false,
} as const satisfies Required<TopicAttributeParams>;

const ATTRIBUTE_NAMES = Object.keys(
  ATTRIBUTE_DEFAULTS,
) as (keyof TopicAttributeParams)[];

const topic = resource<TopicSchema>({
  type: "aws/sns/Topic",
  provider: "@notation/aws/resources",
  deletes: "subscriptions",
  // CreateTopic can return the ARN of a topic that already exists.
  requireCreateResult: true,
  // The blueprint says that a read can return an old value, but not for how
  // long. This is the lag that Queue allows for.
  readLag: 60,
});

const topicSchema = topic.defineSchema({
  Name: {
    propertyType: "param",
    presence: "required",
    primaryKey: true,
    immutable: true,
    value: v.string(),
    // [a-zA-Z0-9-_], a FIFO topic's name ends in .fifo
    physicalName: {
      maxLength: 256,
      ending: (params) => (params.FifoTopic === true ? ".fifo" : ""),
      base: nameBase,
    },
  },
  TopicArn: {
    propertyType: "computed",
    presence: "required",
    value: v.string(),
    immutable: true,
  },
  /** Whether the topic is a FIFO topic. A change replaces the topic. */
  FifoTopic: {
    propertyType: "param",
    presence: "optional",
    immutable: true,
    value: v.boolean(),
    default: false,
  },
  /** The sender name in SMS and email notifications. */
  DisplayName: {
    propertyType: "param",
    presence: "optional",
    value: v.pipe(
      v.string(),
      v.regex(
        /^[^\r\n]{0,100}$/,
        "Expected at most 100 characters, without line breaks",
      ),
    ),
    default: ATTRIBUTE_DEFAULTS.DisplayName,
  },
  /**
   * The KMS key that encrypts messages at rest: an alias, alias ARN, key ID or
   * key ARN. SNS doesn't check that the key exists or can be used. If it
   * can't, publishing fails.
   */
  KmsMasterKeyId: {
    propertyType: "param",
    presence: "optional",
    value: v.nullable(v.pipe(v.string(), v.minLength(1))),
    default: ATTRIBUTE_DEFAULTS.KmsMasterKeyId,
  },
  /** The most bytes a message can hold, with its attributes. */
  MaximumMessageSize: {
    propertyType: "param",
    presence: "optional",
    value: v.pipe(
      v.number(),
      v.integer(),
      v.minValue(1_024),
      v.maxValue(1_048_576),
    ),
    default: ATTRIBUTE_DEFAULTS.MaximumMessageSize,
  },
  /** The hash that signs messages: `1` is SHA1 and `2` is SHA256. */
  SignatureVersion: {
    propertyType: "param",
    presence: "optional",
    value: v.picklist(values.SignatureVersion),
    default: ATTRIBUTE_DEFAULTS.SignatureVersion,
  },
  /** `Active` sends X-Ray traces, if an X-Ray resource policy allows SNS. */
  TracingConfig: {
    propertyType: "param",
    presence: "optional",
    value: v.picklist(values.TracingConfig),
    default: ATTRIBUTE_DEFAULTS.TracingConfig,
  },
  /** FIFO only. Deduplicates messages by a hash of their body. */
  ContentBasedDeduplication: {
    propertyType: "param",
    presence: "optional",
    value: v.boolean(),
    default: ATTRIBUTE_DEFAULTS.ContentBasedDeduplication,
  },
  Tags: {
    propertyType: "param",
    presence: "optional",
    value: v.pipe(
      v.record(
        v.pipe(
          v.string(),
          v.regex(
            /^(?!aws:)[\p{L}\p{Z}\p{N}_.:/=+\-@]{1,128}$/iu,
            "Expected a tag key of 1 to 128 letters, digits, spaces and _ . : / = + - @ that doesn't start with aws:",
          ),
        ),
        v.pipe(
          v.string(),
          v.regex(
            /^[\p{L}\p{Z}\p{N}_.:/=+\-@]{0,256}$/u,
            "Expected a tag value of up to 256 letters, digits, spaces and _ . : / = + - @",
          ),
        ),
      ),
      v.maxEntries(50, "Expected at most 50 tags"),
    ),
    default: {},
  },
} as const);

/**
 * An SNS topic, standard or FIFO. Deploy generates its name, which ends in
 * `.fifo` for a FIFO topic. Create fails when a topic has the name, and deploy
 * doesn't take it over. Delete also deletes the topic's subscriptions, and
 * succeeds when the topic is already gone. SNS refuses to delete a FIFO topic
 * that has a message archive.
 *
 * Follows the blueprint `aws/sns/topic` at version 1.1.3.
 */
export const Topic = topicSchema.defineOperations({
  // CreateTopic returns the ARN of an existing topic when the request matches
  // it, so create checks for the topic first. The error is a plain one,
  // because deploy takes over a resource that is reported as existing.
  create: async (params) => {
    const { Name, FifoTopic, Tags = {} } = params;
    if (await getAttributes(await topicArn(Name))) {
      throw new Error(topicExistsMessage(Name));
    }
    const sns = snsClient();
    try {
      await sns.createTopic({
        Name,
        Attributes: {
          ...changedAttributes(params),
          ...(FifoTopic ? { FifoTopic: "true" } : {}),
        },
        Tags: toTagList(Tags),
      });
    } catch (error) {
      const known = matchError(error, sns.createTopic);
      if (known?.kind === "already exists") {
        throw new Error(topicExistsMessage(Name), { cause: error });
      }
      throw mapToStandardCreateError(error, { known });
    }
  },

  // FifoTopic is left out, because a difference in it would replace the topic.
  // SNS can't change it, so it can't drift.
  read: async (key) => {
    const TopicArn = await topicArn(key.Name);
    const attributes = await getAttributes(TopicArn);
    if (!attributes) throw new ResourceNotFoundError("SNS topic was not found");
    return {
      Name: key.Name,
      TopicArn: attributes.TopicArn,
      DisplayName: attributes.DisplayName,
      KmsMasterKeyId:
        attributes.KmsMasterKeyId ?? ATTRIBUTE_DEFAULTS.KmsMasterKeyId,
      MaximumMessageSize: Number(
        attributes.MaximumMessageSize ?? ATTRIBUTE_DEFAULTS.MaximumMessageSize,
      ),
      SignatureVersion:
        attributes.SignatureVersion ?? ATTRIBUTE_DEFAULTS.SignatureVersion,
      TracingConfig:
        attributes.TracingConfig ?? ATTRIBUTE_DEFAULTS.TracingConfig,
      ContentBasedDeduplication:
        attributes.ContentBasedDeduplication === "true",
      Tags: await getTags(TopicArn),
    };
  },

  // SetTopicAttributes sets one attribute.
  update: async (key, patch, params) => {
    const TopicArn = await topicArn(key.Name);
    const sns = snsClient();
    try {
      for (const name of ATTRIBUTE_NAMES) {
        if (!(name in patch)) continue;
        await sns.setTopicAttributes({
          TopicArn,
          AttributeName: name,
          AttributeValue: encode(params[name] ?? ATTRIBUTE_DEFAULTS[name]),
        });
      }
    } catch (error) {
      throw mapToStandardError(error);
    }
    if ("Tags" in patch) await setTags(TopicArn, params.Tags ?? {});
  },

  // DeleteTopic succeeds when the topic is already gone.
  delete: async (key) => {
    const TopicArn = await topicArn(key.Name);
    try {
      await snsClient().deleteTopic({ TopicArn });
    } catch (error) {
      throw mapToStandardError(error);
    }
  },
});

export type TopicInstance = InstanceType<typeof Topic>;

const topicExistsMessage = (name: string) =>
  `An SNS topic named ${name} already exists, and Notation can't confirm that this deployment created it. If an earlier deploy was interrupted, it may have made the topic. Check the topic in SNS. Delete it and deploy again only if it is yours and has no subscriptions that you need.`;

async function topicArn(name: string): Promise<string> {
  const home = region();
  return `arn:${awsPartition(home)}:sns:${home}:${await getAwsAccountId()}:${name}`;
}

/** Returns undefined when the topic doesn't exist. */
async function getAttributes(
  TopicArn: string,
): Promise<GetTopicAttributesOutput["Attributes"] | undefined> {
  const sns = snsClient();
  try {
    return (await sns.getTopicAttributes({ TopicArn })).Attributes;
  } catch (error) {
    const known = matchError(error, sns.getTopicAttributes);
    if (known?.kind === "not found") return undefined;
    throw mapToStandardError(error, { known });
  }
}

async function getTags(ResourceArn: string): Promise<Record<string, string>> {
  const sns = snsClient();
  try {
    const { Tags = [] } = await sns.listTagsForResource({ ResourceArn });
    return Object.fromEntries(Tags.map(({ Key, Value }) => [Key, Value]));
  } catch (error) {
    const known = matchError(error, sns.listTagsForResource);
    if (known?.kind === "not found") {
      throw new ResourceNotFoundError("SNS topic was not found", {
        cause: error,
      });
    }
    throw mapToStandardError(error, { known });
  }
}

/** Makes the topic's tags equal to `tags`. */
async function setTags(
  ResourceArn: string,
  tags: Record<string, string>,
): Promise<void> {
  const sns = snsClient();
  const current = await getTags(ResourceArn);
  const TagKeys = Object.keys(current).filter(
    (name) => !Object.hasOwn(tags, name),
  );
  try {
    // Untags first, so that the topic stays within 50 tags.
    if (TagKeys.length > 0) await sns.untagResource({ ResourceArn, TagKeys });
    if (Object.keys(tags).length > 0) {
      await sns.tagResource({ ResourceArn, Tags: toTagList(tags) });
    }
  } catch (error) {
    throw mapToStandardError(error);
  }
}

const toTagList = (tags: Record<string, string>) =>
  Object.entries(tags).map(([Key, Value]) => ({ Key, Value }));

/** The attributes that differ from those of a new topic, as SNS takes them. */
function changedAttributes(params: TopicAttributeParams) {
  const encoded: Record<string, string> = {};
  for (const name of ATTRIBUTE_NAMES) {
    const value = params[name];
    if (value !== undefined && value !== ATTRIBUTE_DEFAULTS[name]) {
      encoded[name] = encode(value);
    }
  }
  return encoded;
}

// SNS takes every attribute as a string, and "" removes the KMS key.
const encode = (value: string | number | boolean | null) =>
  value === null ? "" : String(value);
