// Checking level: untested
import * as v from "valibot";
import { matchError } from "@notation/blueprints-core";
import type { GetConfigurationSetOutput } from "@notation/blueprints-aws-sesv2";
import { isUnknownAfterApply, resource, sameValue } from "@notation/resource";
import { change, readOrMissing, remove } from "src/resources/utils/calls";
import { inConfigOrder } from "src/resources/utils/config-order";
import {
  onlyDeclared,
  removedMember,
} from "src/resources/utils/declared-members";
import { mapToStandardCreateError } from "src/resources/utils/errors";
import { optionalPackage } from "src/resources/utils/optional-package";
import { tagList, tagsOfList, type Tags } from "src/resources/utils/tags";
import { seSv2Client } from "./client";
import { setTags } from "./shared";

const values = (
  await optionalPackage(
    "sesv2",
    () => import("@notation/blueprints-aws-sesv2/configuration-set"),
  )
).values;

const NAME = "SESv2ConfigurationSet";

const text = v.pipe(v.string(), v.minLength(1));
const onOff = v.picklist(["ENABLED", "DISABLED"]);

const messageThreading = v.strictObject({
  Status: v.optional(
    v.picklist(values["TrackingOptions.MessageThreading.Status"]),
  ),
  /** What the address in the Reply-To header starts with. */
  ReplyToLocalPartPrefix: v.optional(
    v.pipe(
      v.string(),
      v.regex(
        /^([A-Za-z0-9]([A-Za-z0-9_-]{0,14}[A-Za-z0-9])?)?$/,
        "Expected up to 16 letters, digits, _ and -, starting and ending with a letter or digit",
      ),
    ),
  ),
  ReplyToDisplayName: v.optional(
    v.pipe(
      v.string(),
      v.regex(
        /^[^\r\n"\\]{0,64}$/,
        "Expected up to 64 characters without quotes, backslashes and line breaks",
      ),
    ),
  ),
  /** The Mail Manager rule set that gets the replies. */
  ReplyRuleSetArn: v.optional(text),
});

const options = {
  TrackingOptions: v.strictObject({
    /** A domain of your own for the links that track opens and clicks. */
    CustomRedirectDomain: v.optional(text),
    HttpsPolicy: v.optional(v.picklist(values["TrackingOptions.HttpsPolicy"])),
    MessageThreading: v.optional(messageThreading),
  }),
  DeliveryOptions: v.strictObject({
    /** `REQUIRE` delivers only over an encrypted connection. */
    TlsPolicy: v.optional(v.picklist(values["DeliveryOptions.TlsPolicy"])),
    /** The dedicated IP pool to send from. */
    SendingPoolName: v.optional(text),
    /** How long SES tries to deliver an email, from 300 to 50400 seconds. */
    MaxDeliverySeconds: v.optional(
      v.pipe(v.number(), v.integer(), v.minValue(300), v.maxValue(50_400)),
    ),
    /** `ACCOUNT` uses the mode of the account. */
    SharedPoolDeliveryMode: v.optional(
      v.picklist(values["DeliveryOptions.SharedPoolDeliveryMode"]),
    ),
  }),
  ReputationOptions: v.strictObject({
    /** Whether CloudWatch gets the bounce and complaint rates of the set. */
    ReputationMetricsEnabled: v.boolean(),
  }),
  SendingOptions: v.strictObject({
    /** Whether your app can send email with the set. */
    SendingEnabled: v.boolean(),
  }),
  SuppressionOptions: v.strictObject({
    /** Why SES adds an address to the suppression list. */
    SuppressedReasons: v.optional(
      v.pipe(
        v.array(v.picklist(values["SuppressionOptions.SuppressedReasons"])),
        v.check(
          (reasons) => new Set(reasons).size === reasons.length,
          "Expected each reason once",
        ),
      ),
    ),
    SuppressionScope: v.optional(
      v.picklist(values["SuppressionOptions.SuppressionScope"]),
    ),
    ValidationOptions: v.optional(
      v.strictObject({
        ConditionThreshold: v.strictObject({
          ConditionThresholdEnabled: onOff,
          OverallConfidenceThreshold: v.optional(
            v.strictObject({
              ConfidenceVerdictThreshold: v.picklist(
                values[
                  "SuppressionOptions.ValidationOptions.ConditionThreshold.OverallConfidenceThreshold.ConfidenceVerdictThreshold"
                ],
              ),
            }),
          ),
        }),
      }),
    ),
  }),
  VdmOptions: v.strictObject({
    DashboardOptions: v.optional(
      v.strictObject({ EngagementMetrics: v.optional(onOff) }),
    ),
    GuardianOptions: v.optional(
      v.strictObject({ OptimizedSharedDelivery: v.optional(onOff) }),
    ),
  }),
  ArchivingOptions: v.strictObject({
    /** The Mail Manager archive that gets a copy of each email. */
    ArchiveArn: text,
  }),
  MessageSecurityOptions: v.strictObject({
    /** Whether SES signs the emails with S/MIME. */
    SigningScheme: v.union([
      v.strictObject({ DefaultScheme: v.strictObject({}) }),
      v.strictObject({
        SmimeScheme: v.strictObject({
          SignatureFormat: v.optional(
            v.picklist(
              values[
                "MessageSecurityOptions.SigningScheme.SmimeScheme.SignatureFormat"
              ],
            ),
          ),
        }),
      }),
    ]),
  }),
  ContactListOptions: v.union([
    v.strictObject({ NoContactListOptions: v.strictObject({}) }),
    v.strictObject({
      ListManagementOptions: v.strictObject({
        ContactListName: text,
        TopicName: v.optional(text),
      }),
    }),
  ]),
};

type Options = {
  [name in keyof typeof options]?: v.InferOutput<(typeof options)[name]>;
};

export type SESv2ConfigurationSetKey = { ConfigurationSetName: string };

export type SESv2ConfigurationSetUpdateParams = Options & { Tags?: Tags };

export type SESv2ConfigurationSetCreateParams = SESv2ConfigurationSetKey &
  SESv2ConfigurationSetUpdateParams;

export type SESv2ConfigurationSetSchema = {
  Key: SESv2ConfigurationSetKey;
  CreateParams: SESv2ConfigurationSetCreateParams;
  UpdateParams: SESv2ConfigurationSetUpdateParams;
  ReadResult: {};
};

const option = <K extends keyof typeof options>(name: K) =>
  ({
    propertyType: "param",
    presence: "optional",
    value: options[name],
  }) as const;

const configurationSet = resource<SESv2ConfigurationSetSchema>({
  type: "aws/sesv2/SESv2ConfigurationSet",
  provider: "@notation/aws/resources/sesv2",
  deletes: false,
  untested: true,
  requireCreateResult: true,
});

/**
 * Untested. Replacement is disabled. The settings for the emails that name this
 * set. Deploy leaves each setting alone that the config never had, and refuses
 * to remove one. Create fails if the account already has a set with the name in
 * the region, and deploy doesn't take it over.
 *
 * Follows the blueprint `aws/sesv2/configuration-set` at version 1.0.1.
 */
export const SESv2ConfigurationSet = configurationSet
  .defineSchema({
    ConfigurationSetName: {
      propertyType: "param",
      presence: "required",
      immutable: true,
      primaryKey: true,
      value: v.pipe(
        v.string(),
        v.regex(
          /^[A-Za-z0-9_-]{1,64}$/,
          "Expected 1 to 64 letters, digits, hyphens and underscores",
        ),
      ),
    },
    TrackingOptions: option("TrackingOptions"),
    DeliveryOptions: option("DeliveryOptions"),
    ReputationOptions: option("ReputationOptions"),
    SendingOptions: option("SendingOptions"),
    SuppressionOptions: option("SuppressionOptions"),
    VdmOptions: option("VdmOptions"),
    ArchivingOptions: option("ArchivingOptions"),
    MessageSecurityOptions: option("MessageSecurityOptions"),
    /** The contact list and the topic for the links to unsubscribe. */
    ContactListOptions: option("ContactListOptions"),
    Tags: {
      propertyType: "param",
      presence: "optional",
      default: {},
      value: v.record(v.string(), v.string()),
    },
  } as const)
  .defineOperations({
    create: async ({ ConfigurationSetName, Tags, ...settings }) => {
      try {
        await seSv2Client().createConfigurationSet({
          ConfigurationSetName,
          ...settings,
          Tags: tagList(Tags, "Key", "Value"),
        });
      } catch (error) {
        const known = matchError(error);
        // A plain error, because deploy takes over a resource that is reported
        // as existing.
        if (known?.kind === "already exists") {
          throw new Error(
            `The account already has the configuration set ${ConfigurationSetName} in this region, and Notation can't confirm that this deployment created it. If you changed the ID of the resource in your code, change it back. Otherwise, choose another name. If an earlier deploy was interrupted, it may have made the set. Delete it in SES and deploy again only if nobody sends with it.`,
            { cause: error },
          );
        }
        throw mapToStandardCreateError(error, { known });
      }
    },

    read: async ({ ConfigurationSetName }, _context, params) => {
      const live = await readSet(ConfigurationSetName);
      const settings = {
        ...live,
        SuppressionOptions: {
          SuppressedReasons: [],
          ...live.SuppressionOptions,
        },
        // What a set without these settings does.
        MessageSecurityOptions: live.MessageSecurityOptions ?? {
          SigningScheme: { DefaultScheme: {} },
        },
        ContactListOptions: live.ContactListOptions ?? {
          NoContactListOptions: {},
        },
      };
      const names = (Object.keys(options) as (keyof Options)[]).filter(
        (name) => params?.[name] !== undefined,
      );
      const observed = Object.fromEntries(
        names.map((name) => [
          name,
          // A topic that someone added counts as a difference.
          (name === "ContactListOptions"
            ? settings[name]
            : onlyDeclared<unknown>(settings[name], params?.[name])) ?? null,
        ]),
      ) as Options;
      return {
        ConfigurationSetName,
        ...inConfigOrder(observed, params, [
          "SuppressionOptions.SuppressedReasons",
        ]),
        Tags: tagsOfList(live.Tags, "Key", "Value"),
      };
    },

    update: async ({ ConfigurationSetName }, patch, params) => {
      if (Object.keys(patch).some((name) => name !== "Tags")) {
        const live = await readSet(ConfigurationSetName);
        await putOptions(ConfigurationSetName, patch, params, live);
      }
      if ("Tags" in patch) {
        await setTags(
          NAME,
          "arn:{partition}:ses:{region}:{account}:configuration-set/{ConfigurationSetName}",
          { ConfigurationSetName },
          params.Tags,
        );
      }
    },

    delete: ({ ConfigurationSetName }) =>
      remove(() =>
        seSv2Client().deleteConfigurationSet({ ConfigurationSetName }),
      ),

    rejectChange: (previous, desired) => {
      if (!desired || isUnknownAfterApply(desired)) return undefined;
      const removed = removedMember(previous, desired, { resets: RESETS });
      return removed
        ? `AWS doesn't document how to remove ${removed} from a configuration set. Set the value that you want instead.`
        : undefined;
    },
  });

export type SESv2ConfigurationSetInstance = InstanceType<
  typeof SESv2ConfigurationSet
>;

/** What an update replaces as a whole. */
const RESETS = [
  "Tags",
  "ContactListOptions",
  "MessageSecurityOptions.SigningScheme",
];

const readSet = (ConfigurationSetName: string) =>
  readOrMissing(NAME, () =>
    seSv2Client().getConfigurationSet({ ConfigurationSetName }),
  );

/** Makes the call of each setting that the patch changes. */
async function putOptions(
  ConfigurationSetName: string,
  patch: Options,
  params: Options,
  live: GetConfigurationSetOutput,
): Promise<void> {
  const ses = seSv2Client();
  const set = { ConfigurationSetName };
  /**
   * Calls `put` if it changes something. AWS doesn't document what these calls
   * do to a member that they leave out, so each sends back the live ones.
   */
  const put = async <T extends object>(
    current: T | undefined,
    wanted: T | undefined,
    call: (merged: T) => Promise<unknown>,
  ) => {
    const merged = mergeMembers(current, wanted) as T;
    if (sameValue(merged, { ...current })) return;
    await change(() => call(merged));
  };
  const changed = <K extends keyof Options>(name: K): Options[K] =>
    name in patch ? params[name] : undefined;

  await put(live.ArchivingOptions, changed("ArchivingOptions"), (options) =>
    ses.putConfigurationSetArchivingOptions({ ...set, ...options }),
  );
  await put(live.DeliveryOptions, changed("DeliveryOptions"), (options) =>
    ses.putConfigurationSetDeliveryOptions({ ...set, ...options }),
  );
  const { ReputationMetricsEnabled } = live.ReputationOptions ?? {};
  await put(
    { ReputationMetricsEnabled },
    changed("ReputationOptions"),
    (options) =>
      ses.putConfigurationSetReputationOptions({ ...set, ...options }),
  );
  await put(live.SendingOptions, changed("SendingOptions"), (options) =>
    ses.putConfigurationSetSendingOptions({ ...set, ...options }),
  );
  await put(live.SuppressionOptions, changed("SuppressionOptions"), (options) =>
    ses.putConfigurationSetSuppressionOptions({ ...set, ...options }),
  );
  await put(live.VdmOptions, changed("VdmOptions"), (VdmOptions) =>
    ses.putConfigurationSetVdmOptions({ ...set, VdmOptions }),
  );
  const { MessageThreading: liveThreading, ...liveTracking } =
    live.TrackingOptions ?? {};
  const { MessageThreading, ...tracking } = changed("TrackingOptions") ?? {};
  await put(liveTracking, tracking, (options) =>
    ses.putConfigurationSetTrackingOptions({ ...set, ...options }),
  );

  // UpdateConfigurationSet keeps what it leaves out, also inside
  // MessageThreading.
  await put(liveThreading, MessageThreading, () =>
    ses.updateConfigurationSet({
      ...set,
      TrackingOptions: { MessageThreading },
    }),
  );
  const MessageSecurityOptions = changed("MessageSecurityOptions");
  if (MessageSecurityOptions) {
    await change(() =>
      ses.updateConfigurationSet({ ...set, MessageSecurityOptions }),
    );
  }
  if ("ContactListOptions" in patch) {
    const ContactListOptions = params.ContactListOptions ?? {
      NoContactListOptions: {},
    };
    await change(() =>
      ses.updateConfigurationSet({ ...set, ContactListOptions }),
    );
  }
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/** `current` with the members of `wanted`, also inside nested objects. */
function mergeMembers(current: object = {}, wanted: object = {}): object {
  const merged: Record<string, unknown> = { ...current };
  for (const [name, value] of Object.entries(wanted)) {
    if (value === undefined) continue;
    const before = merged[name];
    merged[name] =
      isObject(before) && isObject(value) ? mergeMembers(before, value) : value;
  }
  return merged;
}
