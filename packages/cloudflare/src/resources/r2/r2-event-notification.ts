import * as v from "valibot";
import {
  resource,
  ResourceNotFoundError,
  ResourceOperationPendingError,
} from "@notation/resource";
import { matchError } from "@notation/blueprints-core";
import type {
  AddEventNotificationRulesInput,
  GetEventNotificationRulesOutput,
} from "@notation/blueprints-cloudflare/r2";
import { values } from "@notation/blueprints-cloudflare/r2/event-notification";
import { mapToStandardCreateError, mapToStandardError } from "src/api/errors";
import { cloudflare, CloudflareApiError, segment } from "src/api/client";
import { r2 } from "src/api/r2";
import { Queue } from "src/resources/queues/queue";
import { bucketLagError } from "./bucket-lag";
import { inBucketQueue } from "./bucket-queue";
import { bucketRequest } from "./bucket-request";
import { jurisdictionSchema, type Jurisdiction } from "./jurisdiction";
import { R2Bucket, type R2BucketInstance } from "./r2-bucket";

// Cloudflare counts the rules of all queues of a bucket together.
const MAX_BUCKET_RULES = 100;

const OVERLAPPING_WRITE_RETRY_MS = 2_000;

type ApiRule = NonNullable<AddEventNotificationRulesInput["rules"]>[number];

type StoredRule = NonNullable<GetEventNotificationRulesOutput["rules"]>[number];

// Cloudflare stores an unpaired surrogate as U+FFFD, so the read would differ
// from the config.
const textSchema = (name: string) =>
  v.pipe(
    v.string(),
    v.maxBytes(1024, `${name} can be at most 1024 bytes in UTF-8.`),
    v.regex(/^\P{Cs}*$/u, `${name} can't have an unpaired surrogate.`),
  );

const ruleSchema = v.strictObject({
  /** The changes to an object that send a message, each listed once. */
  Actions: v.pipe(
    v.array(v.picklist(values["rules[].actions"])),
    v.minLength(1, "An event notification rule needs at least one action."),
    v.check(
      (actions) => new Set(actions).size === actions.length,
      "An event notification rule can't list an action twice.",
    ),
  ),
  /** The start of the keys that the rule applies to. */
  Prefix: v.optional(textSchema("Prefix")),
  /** The end of the keys that the rule applies to. */
  Suffix: v.optional(textSchema("Suffix")),
  /** A label for the rule. */
  Description: v.optional(textSchema("Description")),
});

type Rule = v.InferOutput<typeof ruleSchema>;

/**
 * Returns whether Cloudflare refuses the two rules for one queue. It compares
 * the prefixes and the suffixes separately, and compares them as they are.
 */
function overlap(a: Rule, b: Rule): boolean {
  const [aPrefix, bPrefix] = [a.Prefix ?? "", b.Prefix ?? ""];
  const [aSuffix, bSuffix] = [a.Suffix ?? "", b.Suffix ?? ""];
  return (
    a.Actions.some((action) => b.Actions.includes(action)) &&
    (aPrefix.startsWith(bPrefix) || bPrefix.startsWith(aPrefix)) &&
    (aSuffix.endsWith(bSuffix) || bSuffix.endsWith(aSuffix))
  );
}

const rulesSchema = v.pipe(
  v.array(ruleSchema),
  v.minLength(
    1,
    "An event notification needs at least one rule. To remove the rules, remove the R2EventNotification resource.",
  ),
  v.maxLength(
    MAX_BUCKET_RULES,
    `A bucket can have at most ${MAX_BUCKET_RULES} event notification rules.`,
  ),
  // An update deletes the old rules before it adds the new ones, so a refusal
  // by Cloudflare would leave the bucket without them.
  v.check(
    (rules) =>
      rules.every((a, i) => rules.slice(i + 1).every((b) => !overlap(a, b))),
    "Two event notification rules can't match the same event. Rules that share an action need prefixes or suffixes that exclude each other, such as the prefixes a/ and b/.",
  ),
);

type R2EventNotificationKey = {
  AccountId: string;
  BucketName: string;
  Jurisdiction: Jurisdiction;
  QueueId: string;
};

type R2EventNotificationParams = { Rules: Rule[] };

export type R2EventNotificationSchema = {
  Key: R2EventNotificationKey;
  CreateParams: R2EventNotificationKey & R2EventNotificationParams;
  UpdateParams: R2EventNotificationParams;
  ReadResult: {};
};

export type R2EventNotificationDependencies = {
  bucket: R2BucketInstance;
};

const r2EventNotification = resource<R2EventNotificationSchema>({
  type: "cloudflare/r2/R2EventNotification",
  provider: "@notation/cloudflare/resources",
  deletes: false,
  // Cloudflare refuses to delete a bucket that has event notification rules,
  // and a queue that a bucket has rules for.
  blocksDeleteOf: [R2Bucket.type, Queue.type],
});

const r2EventNotificationSchema = r2EventNotification.defineSchema({
  AccountId: {
    propertyType: "param",
    presence: "required",
    immutable: true,
    secondaryKey: true,
    value: v.string(),
  },
  BucketName: {
    propertyType: "param",
    presence: "required",
    immutable: true,
    secondaryKey: true,
    value: v.string(),
  },
  Jurisdiction: {
    propertyType: "param",
    presence: "required",
    immutable: true,
    secondaryKey: true,
    value: jurisdictionSchema,
  },
  /**
   * The ID of the queue that gets the messages, such as the `QueueId` output
   * of a `Queue`: 32 hexadecimal digits, with or without the hyphens of a
   * UUID. The queue's name isn't accepted.
   */
  QueueId: {
    propertyType: "param",
    presence: "required",
    immutable: true,
    primaryKey: true,
    value: v.pipe(
      v.string(),
      v.regex(
        /^([\da-f]{32}|[\da-f]{8}(-[\da-f]{4}){3}-[\da-f]{12})$/i,
        "QueueId must be the ID of a Cloudflare queue, which has 32 hexadecimal digits. It can't be the queue's name.",
      ),
    ),
  },
  /**
   * The rules of the bucket for this queue, 1 to 100 of them. Two rules can't
   * match the same event.
   */
  Rules: {
    propertyType: "param",
    presence: "required",
    value: rulesSchema,
  },
} as const);

/**
 * Returns the rules in a form that is the same for the config and the read:
 * ordered, and without empty values. Cloudflare returns the rules and their
 * actions in the order in which they were added, which has no effect. It
 * returns a missing prefix or suffix as an empty string, and leaves out an
 * empty description.
 */
const inStandardForm = (rules: Rule[]): Rule[] =>
  rules
    .map(({ Actions, Prefix, Suffix, Description }) => ({
      Actions: Actions.toSorted(),
      ...(Prefix && { Prefix }),
      ...(Suffix && { Suffix }),
      ...(Description && { Description }),
    }))
    .toSorted((a, b) => (identityOf(a) < identityOf(b) ? -1 : 1));

// Two rules in the standard form are the same when their identities are.
const identityOf = (rule: Rule) => JSON.stringify(rule);

const toApiRule = (rule: Rule): ApiRule => ({
  actions: rule.Actions,
  prefix: rule.Prefix,
  suffix: rule.Suffix,
  description: rule.Description,
});

const fromApiRules = (rules: StoredRule[]): Rule[] =>
  inStandardForm(
    rules.map((rule) => ({
      Actions: rule.actions ?? [],
      Prefix: rule.prefix,
      Suffix: rule.suffix,
      Description: rule.description,
    })),
  );

// The Queues calls return an ID without hyphens, and the calls here return it
// with them.
const standardQueueId = (id: string) => id.replaceAll("-", "").toLowerCase();

const keyRequest = (key: R2EventNotificationKey) => ({
  ...bucketRequest(key),
  queue_id: key.QueueId,
});

// The list is empty when the queue has no rules, and when the bucket or the
// queue doesn't exist. For a missing queue, Cloudflare answers this GET as for
// a queue without rules, with 11011 or 11015. Only the PUT and the DELETE
// answer with 11000.
async function getRules(key: R2EventNotificationKey): Promise<StoredRule[]> {
  try {
    return (await r2.getEventNotificationRules(keyRequest(key))).rules ?? [];
  } catch (error) {
    const known = matchError(error, r2.getEventNotificationRules);
    if (known?.kind === "not found") return [];
    throw mapToStandardError(error, { known });
  }
}

/**
 * Returns the bucket's rules for the queue of `key`, and the number of its
 * rules for other queues.
 */
async function getBucketRules(key: R2EventNotificationKey) {
  try {
    const { queues = [] } = await r2.listEventNotificationRules(
      bucketRequest(key),
    );
    const rules: StoredRule[] = [];
    let otherCount = 0;
    for (const queue of queues) {
      if (queue.queueId && standardQueueId(queue.queueId) === key.QueueId) {
        rules.push(...(queue.rules ?? []));
      } else {
        otherCount += queue.rules?.length ?? 0;
      }
    }
    return { rules, otherCount };
  } catch (error) {
    const known = matchError(error, r2.listEventNotificationRules);
    if (known?.kind === "not found") return { rules: [], otherCount: 0 };
    throw mapToStandardError(error, { known });
  }
}

async function addRules(
  key: R2EventNotificationKey,
  rules: Rule[],
  mapError: typeof mapToStandardError,
): Promise<void> {
  try {
    // A retry must check which rules are still missing.
    const { AccountId, BucketName, QueueId, Jurisdiction } = key;
    await cloudflare(
      "PUT",
      `/accounts/${segment(AccountId)}/event_notifications/r2/${segment(BucketName)}/configuration/queues/${segment(QueueId)}`,
      { rules: rules.map(toApiRule) },
      { "cf-r2-jurisdiction": Jurisdiction },
    );
  } catch (error) {
    if (
      error instanceof CloudflareApiError &&
      error.status === 400 &&
      error.hasCode(10085)
    ) {
      throw bucketLagError(key.BucketName, error);
    }
    if (isOverlappingWrite(error)) {
      throw new ResourceOperationPendingError(error.message, {
        retryAfterMs: OVERLAPPING_WRITE_RETRY_MS,
        throttled: true,
        cause: error,
      });
    }
    throw mapError(error);
  }
}

// Cloudflare refuses a PUT with one of these errors when it overlaps in time
// with another write for the queue, and then adds none of its rules. The
// bucket's queue covers only this process, so the other write can come from
// elsewhere.
const isOverlappingWrite = (error: unknown): error is CloudflareApiError =>
  error instanceof CloudflareApiError &&
  (error.hasCode(11010) ||
    (error.hasCode(11014) &&
      error.hasMessage(/configuration for a new queue without a token/)));

/**
 * The rules by which an R2 bucket sends a message to a queue when its objects
 * change. This resource manages all of the bucket's rules for the queue. The
 * bucket can send messages to more queues, each with its own resource.
 *
 * An update deletes the rules that changed and then adds them again, because
 * Cloudflare can't change a rule. A change to an object between the two calls
 * sends no message for those rules. The other rules stay in effect.
 *
 * Create fails when the bucket already has rules for the queue, so rules that
 * were set elsewhere aren't replaced, or deleted by a later destroy.
 *
 * Follows the blueprint `cloudflare/r2/event-notification` at version 1.2.0.
 */
export const R2EventNotification = r2EventNotificationSchema
  .defineOperations({
    // Each operation that writes runs in the bucket's queue. When two PUTs for
    // the same Cloudflare queue arrive at the same time, Cloudflare can fail
    // one of them with 11010. Writes for different Cloudflare queues wait for
    // each other only as a precaution.
    //
    // Check first, as the PUT adds its rules to the rules that exist.
    create: async (params) => {
      await inBucketQueue(params, async () => {
        if ((await getRules(params)).length > 0) {
          throw new Error(
            `The bucket ${params.BucketName} in the ${params.Jurisdiction} jurisdiction of the Cloudflare account ${params.AccountId} already has event notification rules for the queue ${params.QueueId}. Put all of the bucket's rules for the queue in one R2EventNotification. If you changed the id of the R2EventNotification, deploy without the resource, then add it with the new id and deploy again. If the rules were set outside notation, delete them and deploy again.`,
          );
        }
        await addRules(params, params.Rules, mapToStandardCreateError);
      });
    },

    read: async (key) => {
      const rules = await getRules(key);
      if (rules.length === 0) {
        throw new ResourceNotFoundError(
          "The R2 bucket has no event notification rules for the queue",
        );
      }
      return { ...key, Rules: fromApiRules(rules) };
    },

    // Cloudflare refuses a new rule that overlaps an old one, so the old rules
    // go first. A refusal of the new rules would then leave neither, so the
    // bucket's limit is checked before the delete. An attempt after a failure
    // compares the rules again, and makes only the calls that are still needed.
    update: async (key, _patch, params) => {
      await inBucketQueue(key, async () => {
        const { rules, otherCount } = await getBucketRules(key);
        const stored = rules.map((rule) => ({
          id: rule.ruleId!,
          identity: identityOf(fromApiRules([rule])[0]!),
        }));
        const wanted = new Set(params.Rules.map(identityOf));
        const kept = new Set(stored.map((rule) => rule.identity));
        const obsolete = stored.filter((rule) => !wanted.has(rule.identity));
        const added = params.Rules.filter(
          (rule) => !kept.has(identityOf(rule)),
        );
        if (otherCount + params.Rules.length > MAX_BUCKET_RULES) {
          throw new Error(
            `The bucket ${key.BucketName} would have ${otherCount + params.Rules.length} event notification rules, and Cloudflare allows at most ${MAX_BUCKET_RULES} for all queues of a bucket. Its other queues have ${otherCount}. The rules for the queue ${key.QueueId} weren't changed. If this deploy also removes rules for another queue, deploy again.`,
          );
        }
        if (obsolete.length > 0) {
          try {
            await r2.deleteEventNotificationRules({
              ...keyRequest(key),
              ruleIds: obsolete.map((rule) => rule.id),
            });
          } catch (error) {
            throw mapToStandardError(error);
          }
        }
        if (added.length > 0) await addRules(key, added, mapToStandardError);
      });
    },

    // Without rule IDs, the call deletes all rules of the bucket for the
    // queue. It also succeeds when there are none. Cloudflare deletes only a
    // queue without rules, so the rules of a missing queue are gone.
    delete: async (key) => {
      await inBucketQueue(key, async () => {
        try {
          await r2.deleteEventNotificationRules(keyRequest(key));
        } catch (error) {
          const known = matchError(error, r2.deleteEventNotificationRules);
          if (known?.kind === "not found") return;
          throw mapToStandardError(error, { known });
        }
      });
    },
  })
  .requireDependencies<R2EventNotificationDependencies>()
  .deriveParams(async ({ config, deps }) => {
    const key = {
      AccountId: deps.bucket.outputRef("AccountId"),
      BucketName: deps.bucket.outputRef("BucketName"),
      Jurisdiction: deps.bucket.outputRef("Jurisdiction"),
    };
    const { QueueId, Rules } = config;
    // The validators report invalid values after `deriveParams`. The type of
    // config leaves out each param that is in the return type, so the cast
    // keeps `QueueId` and `Rules` in it.
    return {
      ...key,
      QueueId: typeof QueueId === "string" ? standardQueueId(QueueId) : QueueId,
      Rules: v.is(rulesSchema, Rules) ? inStandardForm(Rules) : Rules,
    } as typeof key;
  });

export type R2EventNotificationInstance = InstanceType<
  typeof R2EventNotification
>;
