// Checking level: untested
import * as v from "valibot";
import { matchError } from "@notation/blueprints-core";
import { isUnknownAfterApply, resource } from "@notation/resource";
import { seSv2Client } from "src/resources/sesv2/client";
import {
  change,
  readOrMissing,
  remove,
  removedParam,
} from "src/resources/utils/calls";
import { isSet, refusePlainSecret } from "src/resources/utils/config-params";
import { mapToStandardCreateError } from "src/resources/utils/errors";
import {
  checkCreated,
  createdKey,
  finishCreate,
} from "src/resources/utils/finish-create";
import { optionalPackage } from "src/resources/utils/optional-package";
import { resourceArn } from "src/resources/utils/resource-arn";
import {
  replaceTags,
  tagList,
  tagsOfList,
  type Tags,
} from "src/resources/utils/tags";

const values = (
  await optionalPackage(
    "sesv2",
    () => import("@notation/blueprints-aws-sesv2/email-identity"),
  )
).values;

const NAME = "SESv2EmailIdentity";

const mailFromValue = v.strictObject({
  /** A subdomain of the identity, which needs the MX record of SES. */
  MailFromDomain: v.pipe(v.string(), v.minLength(1)),
  /** What SES does with an email when it doesn't find the MX record. */
  BehaviorOnMxFailure: v.picklist(
    values["MailFromAttributes.BehaviorOnMxFailure"],
  ),
});

type KeyLength =
  (typeof values)["DkimSigningAttributes.NextSigningKeyLength"][number];

export type SESv2EmailIdentityKey = { EmailIdentity: string };

export type SESv2EmailIdentityUpdateParams = {
  NextSigningKeyLength?: KeyLength;
  DomainSigningSelector?: string;
  DomainSigningPrivateKey?: string;
  SigningEnabled?: boolean;
  ConfigurationSetName?: string;
  FeedbackForwardingStatus?: boolean;
  MailFromAttributes?: v.InferOutput<typeof mailFromValue>;
  Tags?: Tags;
};

export type SESv2EmailIdentityCreateParams = SESv2EmailIdentityKey &
  SESv2EmailIdentityUpdateParams;

export type SESv2EmailIdentityReadResult = {
  IdentityType: string;
  VerifiedForSendingStatus: boolean;
  DkimTokens: string[];
  SigningHostedZone?: string;
};

export type SESv2EmailIdentitySchema = {
  Key: SESv2EmailIdentityKey;
  CreateParams: SESv2EmailIdentityCreateParams;
  UpdateParams: SESv2EmailIdentityUpdateParams;
  ReadResult: SESv2EmailIdentityReadResult;
};

const emailIdentity = resource<SESv2EmailIdentitySchema>({
  type: "aws/sesv2/SESv2EmailIdentity",
  provider: "@notation/aws/resources/sesv2",
  deletes: "verification, without which your app can't send",
  untested: true,
  requireCreateResult: true,
});

const emailIdentityItems = {
  /** The domain or the email address. Write a domain in lowercase. */
  EmailIdentity: {
    propertyType: "param",
    presence: "required",
    immutable: true,
    primaryKey: true,
    value: v.pipe(
      v.string(),
      v.regex(
        /^([\w.+=,-]+@)?([a-z0-9]([a-z0-9-]*[a-z0-9])?\.)+[a-z0-9-]*[a-z0-9]$/,
        "Expected a domain, such as example.com, or an email address. Its domain must be in lowercase",
      ),
    ),
  },
  /** The length of the DKIM key that SES makes (Easy DKIM). */
  NextSigningKeyLength: {
    propertyType: "param",
    presence: "optional",
    value: v.picklist(values["DkimSigningAttributes.NextSigningKeyLength"]),
  },
  /** For a DKIM key of your own, the name of its public key in DNS. */
  DomainSigningSelector: {
    propertyType: "param",
    presence: "optional",
    value: v.pipe(
      v.string(),
      v.regex(
        /^[a-zA-Z0-9]([a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?$/,
        "Expected 1 to 63 letters, digits and hyphens",
      ),
    ),
  },
  /**
   * For a DKIM key of your own, the private key in base64, without the lines
   * around it. It must be a credential.
   */
  DomainSigningPrivateKey: {
    propertyType: "param",
    presence: "optional",
    sensitive: true,
    value: v.string(),
  },
  /** Whether SES signs the emails of the identity with DKIM. */
  SigningEnabled: {
    propertyType: "param",
    presence: "optional",
    value: v.boolean(),
  },
  /** The configuration set that SES uses if an email names no other. */
  ConfigurationSetName: {
    propertyType: "param",
    presence: "optional",
    value: v.pipe(v.string(), v.minLength(1)),
  },
  /** Whether SES forwards bounces and complaints by email. */
  FeedbackForwardingStatus: {
    propertyType: "param",
    presence: "optional",
    value: v.boolean(),
  },
  /** The MAIL FROM domain of your own. */
  MailFromAttributes: {
    propertyType: "param",
    presence: "optional",
    value: mailFromValue,
  },
  Tags: {
    propertyType: "param",
    presence: "optional",
    default: {},
    value: v.record(v.string(), v.string()),
  },
  /** `EMAIL_ADDRESS`, `DOMAIN` or `MANAGED_DOMAIN`. */
  IdentityType: {
    propertyType: "computed",
    presence: "required",
    value: v.string(),
  },
  /** Whether SES has verified the identity. */
  VerifiedForSendingStatus: {
    propertyType: "computed",
    presence: "required",
    value: v.boolean(),
    volatile: true,
  },
  /** The names of the CNAME records that verify a domain with Easy DKIM. */
  DkimTokens: {
    propertyType: "computed",
    presence: "required",
    value: v.array(v.string()),
  },
  /** The zone in which SES publishes the public DKIM keys. */
  SigningHostedZone: {
    propertyType: "computed",
    presence: "optional",
    value: v.string(),
  },
} as const;

const OWN_KEY = ["DomainSigningSelector", "DomainSigningPrivateKey"] as const;
const SETTINGS = [
  "SigningEnabled",
  "ConfigurationSetName",
  "FeedbackForwardingStatus",
  "MailFromAttributes",
] as const;

type Params = SESv2EmailIdentityUpdateParams;

/**
 * Untested. Replacement is disabled. A domain or an email address that your app
 * sends from. Deploy doesn't wait until it is verified. Create fails if the
 * account already has the identity in the region, and deploy doesn't take it
 * over. Delete succeeds when it is already gone.
 *
 * Follows the blueprint `aws/sesv2/email-identity` at version 1.0.0.
 */
export const SESv2EmailIdentity = emailIdentity
  .defineSchema(emailIdentityItems)
  .defineOperations({
    create: async (params, context) => {
      const { EmailIdentity } = params;
      if (createdKey(context) === undefined) await createIdentity(params);
      // CreateEmailIdentity can't set these.
      await finishCreate(NAME, EmailIdentity, context, () =>
        putSettings(EmailIdentity, params, params),
      );
    },

    read: async ({ EmailIdentity }, _context, params) => {
      checkCreated(NAME, EmailIdentity);
      const live = await readOrMissing(NAME, () =>
        seSv2Client().getEmailIdentity({ EmailIdentity }),
      );
      const dkim = live.DkimAttributes;
      const ownKey = dkim?.SigningAttributesOrigin === "EXTERNAL";
      const { MailFromDomain, BehaviorOnMxFailure } =
        live.MailFromAttributes ?? {};
      const settings = {
        // SES also returns a length for an identity with a key of your own.
        NextSigningKeyLength: ownKey ? null : dkim?.NextSigningKeyLength,
        // SES returns neither the selector nor the key. If it no longer uses
        // them, an empty text makes the next update send them again.
        DomainSigningSelector: ownKey ? params?.DomainSigningSelector : "",
        DomainSigningPrivateKey: ownKey ? params?.DomainSigningPrivateKey : "",
        SigningEnabled: dkim?.SigningEnabled,
        ConfigurationSetName: live.ConfigurationSetName,
        FeedbackForwardingStatus: live.FeedbackForwardingStatus,
        MailFromAttributes: MailFromDomain
          ? { MailFromDomain, BehaviorOnMxFailure }
          : null,
      };
      return {
        EmailIdentity,
        // Deploy leaves the settings alone that config doesn't have.
        ...(Object.fromEntries(
          Object.entries(settings)
            .filter(([name]) => params?.[name as keyof Params] !== undefined)
            .map(([name, value]) => [name, value ?? null]),
        ) as Params),
        Tags: tagsOfList(live.Tags, "Key", "Value"),
        IdentityType: live.IdentityType,
        VerifiedForSendingStatus: live.VerifiedForSendingStatus,
        DkimTokens: dkim?.Tokens ?? [],
        SigningHostedZone: dkim?.SigningHostedZone,
      };
    },

    update: async ({ EmailIdentity }, patch, params, state) => {
      const removed = removal(
        Object.fromEntries(
          Object.entries(state ?? {}).filter(([name]) => name in patch),
        ),
        params,
      );
      if (removed) throw new Error(removed);
      await putSigning(EmailIdentity, patch, params);
      await putSettings(EmailIdentity, patch, params);
      if ("Tags" in patch) await setTags(EmailIdentity, params.Tags ?? {});
    },

    delete: ({ EmailIdentity }) =>
      remove(() => seSv2Client().deleteEmailIdentity({ EmailIdentity })),

    rejectChange: (previous, desired) =>
      !desired || isUnknownAfterApply(desired)
        ? undefined
        : removal(previous, desired),

    deriveParams: ({ config }) => {
      refusePlainSecret(config, "DomainSigningPrivateKey");
      const [selector, key] = OWN_KEY.map((name) => isSet(config, name));
      if (selector !== key) {
        throw new Error(
          "A DKIM key of your own needs both DomainSigningSelector and DomainSigningPrivateKey.",
        );
      }
      if (key && isSet(config, "NextSigningKeyLength")) {
        throw new Error(
          "NextSigningKeyLength is for a DKIM key that SES makes. Remove it, or remove DomainSigningSelector and DomainSigningPrivateKey.",
        );
      }
      return {};
    },
  });

export type SESv2EmailIdentityInstance = InstanceType<
  typeof SESv2EmailIdentity
>;

/** Why deploy can't make a change that removes a param from the config. */
function removal(previous: Partial<Params>, desired: Params) {
  const setting = removedParam(previous, desired, SETTINGS);
  if (setting) {
    return `AWS doesn't document how to remove ${setting} from an email identity. Set the value that you want instead.`;
  }
  const signing = removedParam(previous, desired, [
    "NextSigningKeyLength",
    "DomainSigningSelector",
  ]);
  // The other kind of key replaces it.
  if (
    !signing ||
    desired.NextSigningKeyLength !== undefined ||
    desired.DomainSigningSelector !== undefined
  ) {
    return undefined;
  }
  return `An email identity always has a DKIM key. Set NextSigningKeyLength to let SES make one, instead of removing ${signing}.`;
}

async function createIdentity(
  params: SESv2EmailIdentityCreateParams,
): Promise<void> {
  const { EmailIdentity } = params;
  const signing = {
    NextSigningKeyLength: params.NextSigningKeyLength,
    DomainSigningSelector: params.DomainSigningSelector,
    DomainSigningPrivateKey: params.DomainSigningPrivateKey,
  };
  const hasSigning = Object.values(signing).some((value) => value);
  try {
    await seSv2Client().createEmailIdentity({
      EmailIdentity,
      Tags: tagList(params.Tags, "Key", "Value"),
      DkimSigningAttributes: hasSigning ? signing : undefined,
      ConfigurationSetName: params.ConfigurationSetName,
    });
  } catch (error) {
    const known = matchError(error);
    // A plain error, because deploy takes over a resource that is reported as
    // existing.
    if (known?.kind === "already exists") {
      throw new Error(
        `The account already has the email identity ${EmailIdentity} in this region, and Notation can't confirm that this deployment created it. If you changed the ID of the resource in your code, change it back. If an earlier deploy was interrupted, it may have made the identity. Delete it in SES and deploy again only if nobody sends with it, because it then has to be verified again.`,
        { cause: error },
      );
    }
    throw mapToStandardCreateError(error, { known });
  }
}

/** Changes the DKIM key. */
async function putSigning(
  EmailIdentity: string,
  patch: Params,
  params: Params,
): Promise<void> {
  const { NextSigningKeyLength, DomainSigningSelector } = params;
  if (DomainSigningSelector !== undefined) {
    if (!OWN_KEY.some((name) => patch[name] !== undefined)) return;
    const { DomainSigningPrivateKey } = params;
    // Deploy has the value of a credential only if its version is new to the
    // identity.
    if (!DomainSigningPrivateKey) {
      throw new Error(
        "SES needs the DomainSigningPrivateKey to change the DomainSigningSelector, and this deploy has no value for it, because its credential didn't change. Give the source of the key a new version in the same deploy.",
      );
    }
    await change(() =>
      seSv2Client().putEmailIdentityDkimSigningAttributes({
        EmailIdentity,
        SigningAttributesOrigin: "EXTERNAL",
        SigningAttributes: { DomainSigningSelector, DomainSigningPrivateKey },
      }),
    );
    return;
  }
  if (!("NextSigningKeyLength" in patch) || !NextSigningKeyLength) return;
  await change(() =>
    seSv2Client().putEmailIdentityDkimSigningAttributes({
      EmailIdentity,
      SigningAttributesOrigin: "AWS_SES",
      SigningAttributes: { NextSigningKeyLength },
    }),
  );
}

/** Makes the call of each setting that the patch changes. */
async function putSettings(
  EmailIdentity: string,
  patch: Params,
  params: Params,
): Promise<void> {
  const ses = seSv2Client();
  const { SigningEnabled, FeedbackForwardingStatus, MailFromAttributes } =
    params;
  const changes = (name: (typeof SETTINGS)[number]) =>
    name in patch && params[name] !== undefined;
  if (changes("SigningEnabled")) {
    await change(() =>
      ses.putEmailIdentityDkimAttributes({ EmailIdentity, SigningEnabled }),
    );
  }
  if (changes("ConfigurationSetName")) {
    await change(() =>
      ses.putEmailIdentityConfigurationSetAttributes({
        EmailIdentity,
        ConfigurationSetName: params.ConfigurationSetName,
      }),
    );
  }
  if (changes("FeedbackForwardingStatus")) {
    await change(() =>
      ses.putEmailIdentityFeedbackAttributes({
        EmailIdentity,
        EmailForwardingEnabled: FeedbackForwardingStatus,
      }),
    );
  }
  if (changes("MailFromAttributes")) {
    await change(() =>
      ses.putEmailIdentityMailFromAttributes({
        EmailIdentity,
        ...MailFromAttributes,
      }),
    );
  }
}

async function setTags(EmailIdentity: string, wanted: Tags): Promise<void> {
  const ses = seSv2Client();
  const ResourceArn = await resourceArn(
    "arn:{partition}:ses:{region}:{account}:identity/{EmailIdentity}",
    { EmailIdentity },
  );
  const { Tags } = await readOrMissing(NAME, () =>
    ses.listTagsForResource({ ResourceArn }),
  );
  await change(() =>
    replaceTags(tagsOfList(Tags, "Key", "Value"), wanted, {
      untag: (TagKeys) => ses.untagResource({ ResourceArn, TagKeys }),
      tag: (tags) =>
        ses.tagResource({
          ResourceArn,
          Tags: tagList(tags, "Key", "Value") ?? [],
        }),
    }),
  );
}
