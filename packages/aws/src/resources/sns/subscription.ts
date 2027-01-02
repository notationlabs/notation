// Checking level: standard
import * as v from "valibot";
import {
  isPlainObject,
  resource,
  ResourceDeletionRefusedError,
  ResourceNotFoundError,
} from "@notation/resource";
import { matchError } from "@notation/blueprints-core";
import type {
  GetSubscriptionAttributesOutput,
  ListSubscriptionsByTopicOutput,
} from "@notation/blueprints-aws-sns";
import {
  values,
  type SubscriptionFilterPolicyScope,
} from "@notation/blueprints-aws-sns/subscription";
import { snsClient } from "src/resources/utils/aws-clients";
import {
  mapToStandardCreateError,
  mapToStandardError,
} from "src/resources/utils/errors";
import { AwsSchema } from "src/resources/utils/types";
import { Topic } from "./topic";

// SNS also delivers to `http` and `https`. Their URL often holds a secret, and
// state would keep it as text, because a credential can't be a fixed param.
const PROTOCOLS = [
  "sqs",
  "lambda",
  "firehose",
  "application",
  "sms",
  "email",
  "email-json",
] as const;

type Protocol = (typeof PROTOCOLS)[number];

/** A JSON value in a filter policy. */
export type FilterPolicyValue =
  | string
  | number
  | boolean
  | null
  | FilterPolicyValue[]
  | { [key: string]: FilterPolicyValue };

export type FilterPolicy = { [key: string]: FilterPolicyValue };

type SubscriptionUpdateParams = {
  RawMessageDelivery?: boolean;
  FilterPolicy?: FilterPolicy | null;
  FilterPolicyScope?: SubscriptionFilterPolicyScope;
  RedrivePolicy?: { deadLetterTargetArn: string } | null;
  SubscriptionRoleArn?: string | null;
};

type SubscriptionParams = SubscriptionUpdateParams & {
  TopicArn: string;
  Protocol: Protocol;
  Endpoint: string;
};

export type SubscriptionSchema = AwsSchema<{
  Key: { SubscriptionArn: string };
  CreateParams: SubscriptionParams;
  UpdateParams: SubscriptionUpdateParams;
  ReadResult: Required<SubscriptionUpdateParams> & {
    PendingConfirmation: boolean;
  };
}>;

const isEmail = (protocol: unknown) =>
  protocol === "email" || protocol === "email-json";

const subscription = resource<SubscriptionSchema>({
  type: "aws/sns/Subscription",
  provider: "@notation/aws/resources",
  deletes: ({ Protocol }) =>
    isEmail(Protocol) ? "the recipient's confirmation" : false,
  // SNS deletes the subscriptions of a topic some time after the topic. Until
  // then, one could deliver the messages of a new topic of the same name.
  blocksDeleteOf: [Topic.type],
  // Another topic, protocol or endpoint makes another subscription. So both can
  // exist, and no message is missed between them.
  replaceCreatesFirst: true,
  readLagsCreate: true,
  // The blueprint doesn't say how long a read can return an old value. This is
  // the lag that Topic allows for.
  readLag: 60,
});

const filterPolicyValue: v.GenericSchema<FilterPolicyValue> = v.lazy(() =>
  v.union([
    v.string(),
    v.pipe(v.number(), v.finite()),
    v.boolean(),
    v.null(),
    v.array(filterPolicyValue),
    v.record(v.string(), filterPolicyValue),
  ]),
);

const arn = (service: string, text: string) =>
  v.pipe(
    v.string(),
    v.regex(new RegExp(`^arn:[a-z-]+:${service}:`), `Expected ${text}`),
  );

const subscriptionSchema = subscription.defineSchema({
  /** The topic's ARN with an ID that SNS assigns. */
  SubscriptionArn: {
    propertyType: "computed",
    presence: "required",
    primaryKey: true,
    value: v.string(),
  },
  TopicArn: {
    propertyType: "param",
    presence: "required",
    immutable: true,
    value: arn("sns", "the ARN of an SNS topic"),
  },
  Protocol: {
    propertyType: "param",
    presence: "required",
    immutable: true,
    value: v.picklist(PROTOCOLS),
  },
  /**
   * Where SNS delivers: the ARN of a queue, function, delivery stream or
   * platform endpoint, a phone number or an email address.
   */
  Endpoint: {
    propertyType: "param",
    presence: "required",
    immutable: true,
    value: v.pipe(v.string(), v.minLength(1)),
  },
  /**
   * Whether SNS delivers the message as it was published, without its JSON
   * envelope. Only for `sqs` and `firehose`.
   */
  RawMessageDelivery: {
    propertyType: "param",
    presence: "optional",
    value: v.boolean(),
    default: false,
  },
  /** Which messages SNS delivers. Without it, SNS delivers every message. */
  FilterPolicy: {
    propertyType: "param",
    presence: "optional",
    value: v.nullable(
      v.pipe(
        v.record(v.string(), filterPolicyValue),
        v.minEntries(1, "Expected a rule. Leave out FilterPolicy for none"),
      ),
    ),
    default: null,
  },
  /** Whether `FilterPolicy` matches the attributes or the body of a message. */
  FilterPolicyScope: {
    propertyType: "param",
    presence: "optional",
    value: v.picklist(values.FilterPolicyScope),
    default: "MessageAttributes",
  },
  /** The SQS queue that gets the messages that SNS can't deliver. */
  RedrivePolicy: {
    propertyType: "param",
    presence: "optional",
    value: v.nullable(
      v.strictObject({
        deadLetterTargetArn: arn("sqs", "the ARN of an SQS queue"),
      }),
    ),
    default: null,
  },
  /** The role that SNS uses to write to a delivery stream. Only for `firehose`. */
  SubscriptionRoleArn: {
    propertyType: "param",
    presence: "optional",
    value: v.nullable(arn("iam", "the ARN of an IAM role")),
    default: null,
  },
  /** Whether SNS still waits for someone to confirm the subscription. */
  PendingConfirmation: {
    propertyType: "computed",
    presence: "required",
    value: v.boolean(),
    volatile: true,
  },
} as const);

/**
 * Delivers the messages of an SNS topic to a queue, a function, a delivery
 * stream, a mobile app, a phone number or an email address. Create fails if the
 * topic already has a subscription for the endpoint, and deploy doesn't take it
 * over. If someone else subscribes the endpoint between the lookup and the
 * create, deploy takes their subscription over.
 *
 * Follows the blueprint `aws/sns/subscription` at version 1.1.1.
 */
export const Subscription = subscriptionSchema.defineOperations({
  // Subscribe returns an existing subscription if its attributes don't differ,
  // so create looks for one first. The error is a plain one, because deploy
  // takes over a resource that is reported as existing.
  create: async (params) => {
    const { TopicArn, Protocol, Endpoint } = params;
    if (await findSubscription(params)) throw new Error(existsMessage(params));
    const sns = snsClient();
    let SubscriptionArn: string | undefined;
    try {
      ({ SubscriptionArn } = await sns.subscribe({
        TopicArn,
        Protocol,
        Endpoint,
        Attributes: createAttributes(params),
        // Without it, SNS returns no ARN for one that needs confirmation.
        ReturnSubscriptionArn: true,
      }));
    } catch (error) {
      const known = matchError(error, sns.subscribe);
      if (known?.kind === "already exists") {
        throw new Error(existsMessage(params), { cause: error });
      }
      throw mapToStandardCreateError(error, { known });
    }
    if (!SubscriptionArn?.startsWith("arn:")) {
      throw new Error(
        `SNS returned no ARN for the new subscription of ${Endpoint}. Check the subscriptions of ${TopicArn} before you deploy again.`,
      );
    }
    return { SubscriptionArn };
  },

  // TopicArn, Protocol and Endpoint are left out. SNS can't change them, and a
  // difference in how SNS writes one would replace the subscription.
  read: async ({ SubscriptionArn }) => {
    const live = await getAttributes(SubscriptionArn);
    return {
      SubscriptionArn,
      RawMessageDelivery: live.RawMessageDelivery === "true",
      FilterPolicy: live.FilterPolicy ? JSON.parse(live.FilterPolicy) : null,
      FilterPolicyScope: live.FilterPolicyScope ?? "MessageAttributes",
      RedrivePolicy: live.RedrivePolicy ? JSON.parse(live.RedrivePolicy) : null,
      SubscriptionRoleArn: live.SubscriptionRoleArn ?? null,
      PendingConfirmation: live.PendingConfirmation === "true",
    };
  },

  // SetSubscriptionAttributes sets one attribute, and keeps the others.
  update: async ({ SubscriptionArn }, patch, params) => {
    const sns = snsClient();
    for (const [AttributeName, AttributeValue] of changes(patch, params)) {
      try {
        await sns.setSubscriptionAttributes({
          SubscriptionArn,
          AttributeName,
          AttributeValue,
        });
      } catch (error) {
        throw mapToStandardError(error);
      }
    }
  },

  // Unsubscribe succeeds if the subscription is already gone.
  delete: async ({ SubscriptionArn }) => {
    const sns = snsClient();
    try {
      await sns.unsubscribe({ SubscriptionArn });
    } catch (error) {
      const known = matchError(error, sns.unsubscribe);
      if (known?.kind === "not found") return;
      if (known?.kind === "refused") {
        throw new ResourceDeletionRefusedError(
          `SNS can't delete the subscription ${SubscriptionArn} until its recipient confirms it. Confirm it and run the command again, or run it again after 48 hours, when SNS deletes a subscription that nobody confirmed.`,
          { cause: error },
        );
      }
      throw mapToStandardError(error, { known });
    }
  },

  deriveParams: ({ config }) => {
    checkConfig(config);
    return {};
  },
});

export type SubscriptionInstance = InstanceType<typeof Subscription>;

const existsMessage = ({ TopicArn, Protocol, Endpoint }: SubscriptionParams) =>
  `The topic ${TopicArn} already has a subscription of ${Endpoint} with the protocol ${Protocol}, and Notation can't confirm that this deployment created it. If an earlier deploy was interrupted, it may have made the subscription. Check it in SNS. Delete it and deploy again only if it is yours.`;

type Listed = ListSubscriptionsByTopicOutput["Subscriptions"][number];

/**
 * Looks through every page for a subscription of the endpoint. It ignores the
 * case of an email address, because SNS might store it in another one. The
 * names in an ARN are case-sensitive.
 */
async function findSubscription({
  TopicArn,
  Protocol,
  Endpoint,
}: SubscriptionParams): Promise<Listed | undefined> {
  const sns = snsClient();
  const comparable = (endpoint: string) =>
    isEmail(Protocol) ? endpoint.toLowerCase() : endpoint;
  const tokens = new Set<string>();
  let NextToken: string | undefined;
  do {
    let page: ListSubscriptionsByTopicOutput;
    try {
      page = await sns.listSubscriptionsByTopic({ TopicArn, NextToken });
    } catch (error) {
      throw mapToStandardError(error);
    }
    const found = (page.Subscriptions ?? []).find(
      (entry) =>
        entry.Protocol === Protocol &&
        comparable(entry.Endpoint) === comparable(Endpoint),
    );
    if (found) return found;
    NextToken = page.NextToken || undefined;
    if (NextToken && tokens.has(NextToken)) {
      throw new Error("The list of subscriptions returned the same page again");
    }
    if (NextToken) tokens.add(NextToken);
  } while (NextToken);
  return undefined;
}

async function getAttributes(
  SubscriptionArn: string,
): Promise<GetSubscriptionAttributesOutput["Attributes"]> {
  const sns = snsClient();
  try {
    return (await sns.getSubscriptionAttributes({ SubscriptionArn }))
      .Attributes;
  } catch (error) {
    const known = matchError(error, sns.getSubscriptionAttributes);
    if (known?.kind === "not found") {
      throw new ResourceNotFoundError("SNS subscription was not found", {
        cause: error,
      });
    }
    throw mapToStandardError(error, { known });
  }
}

/** The attributes that differ from those of a new subscription. */
function createAttributes(params: SubscriptionParams) {
  const { FilterPolicy, RedrivePolicy, SubscriptionRoleArn } = params;
  return {
    ...(params.RawMessageDelivery && { RawMessageDelivery: "true" }),
    ...(FilterPolicy && {
      FilterPolicy: JSON.stringify(FilterPolicy),
      FilterPolicyScope: params.FilterPolicyScope ?? "MessageAttributes",
    }),
    ...(RedrivePolicy && { RedrivePolicy: JSON.stringify(RedrivePolicy) }),
    ...(SubscriptionRoleArn && { SubscriptionRoleArn }),
  };
}

type Change = [name: keyof SubscriptionUpdateParams, value: string | undefined];

/** The attributes to set, in an order that SNS accepts. */
function changes(
  patch: SubscriptionUpdateParams,
  params: SubscriptionUpdateParams,
): Change[] {
  const result: Change[] = [];
  // First, so that messages that fail during the update aren't lost.
  if ("RedrivePolicy" in patch) {
    result.push([
      "RedrivePolicy",
      // Only a request without a value removes it.
      params.RedrivePolicy ? JSON.stringify(params.RedrivePolicy) : undefined,
    ]);
  }
  if ("SubscriptionRoleArn" in patch && params.SubscriptionRoleArn) {
    result.push(["SubscriptionRoleArn", params.SubscriptionRoleArn]);
  }
  if ("RawMessageDelivery" in patch) {
    result.push([
      "RawMessageDelivery",
      String(params.RawMessageDelivery ?? false),
    ]);
  }
  if ("FilterPolicy" in patch || "FilterPolicyScope" in patch) {
    result.push(...filterChanges(params));
  }
  return result;
}

/**
 * Always sets the scope too, because SNS hides the scope of a subscription
 * without a policy and uses it again for the next policy. A nested policy needs
 * the scope `MessageBody` first. A policy for attributes comes before its scope,
 * because SNS refuses that scope while the policy is nested.
 */
function filterChanges(params: SubscriptionUpdateParams): Change[] {
  if (!params.FilterPolicy) return [["FilterPolicy", "{}"]];
  const policy: Change = ["FilterPolicy", JSON.stringify(params.FilterPolicy)];
  const scope = params.FilterPolicyScope ?? "MessageAttributes";
  return scope === "MessageBody"
    ? [["FilterPolicyScope", scope], policy]
    : [policy, ["FilterPolicyScope", scope]];
}

/**
 * Whether the config sets the param. Doesn't read it, because its value can
 * come from an output that plan doesn't know yet.
 */
function isSet(config: Partial<SubscriptionParams>, name: string): boolean {
  const property = Object.getOwnPropertyDescriptor(config, name);
  return Boolean(property?.get) || property?.value != null;
}

/** Refuses at plan what SNS would refuse, some of it partway through an update. */
function checkConfig(config: Partial<SubscriptionParams>): void {
  const { Protocol } = config;
  if (isSet(config, "SubscriptionRoleArn") !== (Protocol === "firehose")) {
    throw new Error(
      Protocol === "firehose"
        ? "A firehose subscription needs SubscriptionRoleArn, the role that SNS uses to write to the delivery stream."
        : "SubscriptionRoleArn is only for the protocol firehose.",
    );
  }
  if (
    config.RawMessageDelivery &&
    Protocol !== "sqs" &&
    Protocol !== "firehose"
  ) {
    throw new Error(
      "RawMessageDelivery is only for the protocols sqs and firehose.",
    );
  }
  // SNS removes spaces and hyphens, so the lookup would miss the number.
  if (Protocol === "sms" && !/^\+[0-9]{1,15}$/.test(config.Endpoint ?? "")) {
    throw new Error(
      "Endpoint must be a phone number with a plus sign and digits only, such as +12065550100.",
    );
  }
  if (!isSet(config, "FilterPolicy")) {
    if (config.FilterPolicyScope === "MessageBody") {
      throw new Error("FilterPolicyScope needs a FilterPolicy.");
    }
    return;
  }
  const policy = Object.getOwnPropertyDescriptor(config, "FilterPolicy")?.value;
  if (config.FilterPolicyScope === "MessageBody" || !isPlainObject(policy)) {
    return;
  }
  const nested = Object.keys(policy).find((name) =>
    isPlainObject(policy[name]),
  );
  if (nested !== undefined) {
    throw new Error(
      `The rule ${nested} of FilterPolicy is nested, which needs FilterPolicyScope: "MessageBody".`,
    );
  }
}
