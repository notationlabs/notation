// Checking level: untested
import * as v from "valibot";
import { matchError } from "@notation/blueprints-core";
import {
  isUnknownAfterApply,
  resource,
  type ResourceOperationContext,
} from "@notation/resource";
import type { SetPlatformApplicationAttributesInput } from "@notation/blueprints-aws-sns";
import { nameBase } from "src/id";
import { snsClient } from "src/resources/utils/aws-clients";
import {
  change,
  orMissing,
  readOrMissing,
  remove,
  removedParam,
} from "src/resources/utils/calls";
import {
  isSet,
  knownValue,
  refusePlainSecret,
} from "src/resources/utils/config-params";
import { mapToStandardCreateError } from "src/resources/utils/errors";
import {
  checkCreated,
  createdKey,
  finishCreate,
} from "src/resources/utils/finish-create";
import { resourceArn } from "src/resources/utils/resource-arn";
import type { AwsSchema } from "src/resources/utils/types";
import { waiting } from "src/resources/utils/wait";

const NAME = "SNS platform application";

// The blueprint also lists MPNS, which SNS no longer accepts.
const PLATFORMS = [
  "ADM",
  "APNS",
  "APNS_SANDBOX",
  "BAIDU",
  "GCM",
  "WNS",
] as const;

type Platform = (typeof PLATFORMS)[number];

const TOPICS = [
  "EventEndpointCreated",
  "EventEndpointDeleted",
  "EventEndpointUpdated",
  "EventDeliveryFailure",
] as const;
const ROLES = ["SuccessFeedbackRoleArn", "FailureFeedbackRoleArn"] as const;
/** The attributes that an empty text removes. */
const REMOVABLE = [...TOPICS, ...ROLES] as const;

const APPLE_IDS = ["ApplePlatformTeamID", "ApplePlatformBundleID"] as const;
const SECRETS = ["PlatformPrincipal", "PlatformCredential"] as const;
/** SNS takes these only together. */
const TOGETHER = [...SECRETS, ...APPLE_IDS] as const;

export type PlatformApplicationUpdateParams = {
  PlatformPrincipal?: string;
  PlatformCredential: string;
  ApplePlatformTeamID?: string;
  ApplePlatformBundleID?: string;
  Enabled?: boolean;
  SuccessFeedbackSampleRate?: number;
} & { [Name in (typeof REMOVABLE)[number]]?: string | null };

type CreateParams = PlatformApplicationUpdateParams & {
  Name: string;
  Platform: Platform;
};

export type PlatformApplicationSchema = AwsSchema<{
  Key: { PlatformApplicationArn: string };
  CreateParams: CreateParams;
  UpdateParams: PlatformApplicationUpdateParams;
  ReadResult: Omit<PlatformApplicationUpdateParams, (typeof SECRETS)[number]>;
}>;

const platformApplication = resource<PlatformApplicationSchema>({
  type: "aws/sns/PlatformApplication",
  provider: "@notation/aws/resources",
  deletes: "endpoints, which are the registered devices",
  untested: true,
  // CreatePlatformApplication can return the ARN of one that already exists.
  requireCreateResult: true,
  readLagsCreate: true,
  readLag: 24,
});

const topicArn = {
  propertyType: "param",
  presence: "optional",
  value: v.nullable(
    v.pipe(
      v.string(),
      v.regex(/^arn:[a-z-]+:sns:/, "Expected the ARN of an SNS topic"),
    ),
  ),
  default: null,
} as const;

const roleArn = {
  propertyType: "param",
  presence: "optional",
  value: v.nullable(
    v.pipe(
      v.string(),
      v.regex(/^arn:[a-z-]+:iam:/, "Expected the ARN of an IAM role"),
    ),
  ),
  default: null,
} as const;

const appleId = {
  propertyType: "param",
  presence: "optional",
  value: v.pipe(v.string(), v.minLength(1)),
} as const;

const secret = {
  propertyType: "param",
  sensitive: true,
  value: v.string(),
} as const;

const platformApplicationSchema = platformApplication.defineSchema({
  PlatformApplicationArn: {
    propertyType: "computed",
    presence: "required",
    primaryKey: true,
    value: v.string(),
  },
  Name: {
    propertyType: "param",
    presence: "required",
    immutable: true,
    value: v.string(),
    // [a-zA-Z0-9-_.]
    physicalName: { maxLength: 256, base: nameBase },
  },
  /** The push service. `GCM` is Firebase Cloud Messaging. */
  Platform: {
    propertyType: "param",
    presence: "required",
    immutable: true,
    value: v.picklist(PLATFORMS),
  },
  /**
   * What identifies you to the push service: a PEM certificate or the ID of a
   * signing key for Apple, and a client ID for ADM, Baidu and WNS. `GCM` has
   * none. It must be a credential.
   */
  PlatformPrincipal: { ...secret, presence: "optional" },
  /**
   * The secret that goes with the principal: a private key, a signing key, a
   * client secret, or the service account key of `GCM`. It must be a credential.
   */
  PlatformCredential: { ...secret, presence: "required" },
  /** The ID of the Apple developer team. Only for a signing key. */
  ApplePlatformTeamID: appleId,
  /** The bundle ID of the Apple app. Only for a signing key. */
  ApplePlatformBundleID: appleId,
  Enabled: {
    propertyType: "param",
    presence: "optional",
    value: v.boolean(),
    default: true,
  },
  /** The topic that gets an event when an endpoint is added. */
  EventEndpointCreated: topicArn,
  /** The topic that gets an event when an endpoint is deleted. */
  EventEndpointDeleted: topicArn,
  /** The topic that gets an event when an attribute of an endpoint changes. */
  EventEndpointUpdated: topicArn,
  /** The topic that gets an event when a delivery fails for good. */
  EventDeliveryFailure: topicArn,
  /** The role with which SNS logs successful deliveries to CloudWatch. */
  SuccessFeedbackRoleArn: roleArn,
  /** The role with which SNS logs failed deliveries to CloudWatch. */
  FailureFeedbackRoleArn: roleArn,
  /** The percentage of successful deliveries that SNS logs. */
  SuccessFeedbackSampleRate: {
    propertyType: "param",
    presence: "optional",
    value: v.pipe(v.number(), v.integer(), v.minValue(0), v.maxValue(100)),
  },
} as const);

/**
 * Untested. Replacement is disabled. The credentials with which SNS sends push
 * notifications to one mobile app through one push service. Deploy generates
 * its name. Create fails if an application has the name, and deploy doesn't
 * take it over. Delete also deletes the application's endpoints, and succeeds
 * when the application is already gone. The state never holds the credentials.
 *
 * Follows the blueprint `aws/sns/platform-application` at version 1.1.0.
 */
export const PlatformApplication = platformApplicationSchema.defineOperations({
  create: async (params, context) => {
    const PlatformApplicationArn =
      createdKey(context) ?? (await createApplication(params));
    // CreatePlatformApplication ignores Enabled.
    if (params.Enabled === false) {
      await finishCreate(NAME, PlatformApplicationArn, context, (created) =>
        disableNew(PlatformApplicationArn, created),
      );
    }
    return { PlatformApplicationArn };
  },

  // Name and Platform are left out. SNS can't change them, because they are
  // part of the ARN. SNS never returns the credentials.
  read: async ({ PlatformApplicationArn }, _context, params) => {
    checkCreated(NAME, PlatformApplicationArn);
    const live = await readAttributes(PlatformApplicationArn);
    const rate = live.SuccessFeedbackSampleRate;
    return {
      PlatformApplicationArn,
      Enabled: live.Enabled !== "false",
      // SNS returns an empty text for a role that was removed.
      ...Object.fromEntries(
        REMOVABLE.map((name) => [name, live[name] || null]),
      ),
      ...(params?.SuccessFeedbackSampleRate !== undefined && {
        // Without a rate, SNS logs nothing that deploy knows of.
        SuccessFeedbackSampleRate: rate ? Number(rate) : 0,
      }),
      ...Object.fromEntries(
        APPLE_IDS.filter((name) => params?.[name] !== undefined).map((name) => [
          name,
          live[name] ?? "",
        ]),
      ),
    };
  },

  // SNS keeps the attributes that a request leaves out.
  update: async ({ PlatformApplicationArn }, patch, params, state) => {
    const removed = removal(
      Object.fromEntries(
        Object.entries(state ?? {}).filter(([name]) => name in patch),
      ),
      params,
    );
    if (removed) throw new Error(removed);

    const attributes: Attributes = {};
    for (const name of REMOVABLE) {
      if (name in patch) attributes[name] = params[name] ?? "";
    }
    if ("SuccessFeedbackSampleRate" in patch) {
      attributes.SuccessFeedbackSampleRate = text(
        params.SuccessFeedbackSampleRate,
      );
    }
    // SNS removes the Apple IDs when an update changes to a certificate.
    const credentials =
      TOGETHER.some((name) => name in patch && params[name] !== undefined) ||
      removedParam(state ?? {}, params, APPLE_IDS) !== undefined;
    if (credentials) {
      checkComplete(params);
      for (const name of TOGETHER) attributes[name] = params[name];
    }
    if ("Enabled" in patch) attributes.Enabled = enabled(params);
    await setAttributes(PlatformApplicationArn, attributes);

    // SNS enables an application when its credentials change.
    if (credentials && params.Enabled === false) {
      await setAttributes(PlatformApplicationArn, { Enabled: "false" });
    }
  },

  // DeletePlatformApplication succeeds when the application is already gone.
  delete: ({ PlatformApplicationArn }) =>
    remove(() =>
      snsClient().deletePlatformApplication({ PlatformApplicationArn }),
    ),

  rejectChange: (previous, desired) =>
    !desired || isUnknownAfterApply(desired)
      ? undefined
      : removal(previous, desired),

  deriveParams: ({ config }) => {
    for (const name of SECRETS) refusePlainSecret(config, name);
    checkConfig(config);
    return {};
  },
});

export type PlatformApplicationInstance = InstanceType<
  typeof PlatformApplication
>;

type Attributes = SetPlatformApplicationAttributesInput["Attributes"];

const text = (value: number | undefined) =>
  value === undefined ? undefined : String(value);

const enabled = ({ Enabled }: { Enabled?: boolean }) =>
  Enabled === false ? "false" : "true";

/** Checks the config at plan, without reading a value that isn't known yet. */
function checkConfig(config: Partial<CreateParams>): void {
  const platform = knownValue(config, "Platform");
  if (platform === undefined) return;
  const principal = isSet(config, "PlatformPrincipal");
  if (platform === "GCM" && principal) {
    throw new Error(
      "The platform GCM has no PlatformPrincipal. Set only PlatformCredential.",
    );
  }
  if (platform !== "GCM" && !principal) {
    throw new Error(`The platform ${platform} needs a PlatformPrincipal.`);
  }
  const [team, bundle] = APPLE_IDS.map((name) => isSet(config, name));
  if (team !== bundle) {
    throw new Error(
      "A signing key of Apple needs both ApplePlatformTeamID and ApplePlatformBundleID.",
    );
  }
  if (team && !platform.startsWith("APNS")) {
    throw new Error(
      `ApplePlatformTeamID and ApplePlatformBundleID are only for the platforms APNS and APNS_SANDBOX, not for ${platform}.`,
    );
  }
}

/** Why deploy can't make a change that removes a param from the config. */
function removal(
  previous: Partial<PlatformApplicationUpdateParams>,
  desired: Partial<PlatformApplicationUpdateParams>,
): string | undefined {
  return removedParam(previous, desired, ["SuccessFeedbackSampleRate"])
    ? "SNS can't remove SuccessFeedbackSampleRate. Set it to the percentage that you want, such as 0."
    : undefined;
}

/**
 * Deploy has the value of a credential only if its version is new to the
 * application. SNS needs all of the values to change one of them.
 */
function checkComplete(
  params: PlatformApplicationUpdateParams & { Platform?: string },
): void {
  const needed = SECRETS.filter(
    (name) => name !== "PlatformPrincipal" || params.Platform !== "GCM",
  );
  const missing = needed.find((name) => params[name] === undefined);
  if (!missing) return;
  throw new Error(
    `SNS changes the PlatformPrincipal, the PlatformCredential and the Apple IDs of an application only together, and this deploy has no value for ${missing}, because its credential didn't change. Give the sources of both credentials a new version in the same deploy, such as with the same new \`version\`.`,
  );
}

async function createApplication(params: CreateParams): Promise<string> {
  const { Name, Platform, PlatformCredential } = params;
  const arn = await resourceArn(
    "arn:{partition}:sns:{region}:{account}:app/{Platform}/{Name}",
    { Platform, Name },
  );
  if (await orMissing(readAttributes(arn))) throw new Error(exists(arn));
  const Attributes = {
    PlatformCredential,
    PlatformPrincipal: params.PlatformPrincipal,
    ApplePlatformTeamID: params.ApplePlatformTeamID,
    ApplePlatformBundleID: params.ApplePlatformBundleID,
    SuccessFeedbackSampleRate: text(params.SuccessFeedbackSampleRate),
    ...Object.fromEntries(
      REMOVABLE.map((name) => [name, params[name] ?? undefined]),
    ),
  };
  let output;
  try {
    output = await snsClient().createPlatformApplication({
      Name,
      Platform,
      Attributes,
    });
  } catch (error) {
    const known = matchError(error);
    // A plain error, because deploy takes over a resource that is reported as
    // existing.
    if (known?.kind === "already exists") {
      throw new Error(exists(arn), { cause: error });
    }
    throw mapToStandardCreateError(error, { known });
  }
  if (!output.PlatformApplicationArn) {
    throw new Error(
      `SNS returned no ARN for the new platform application ${Name}. Check your account before you deploy again.`,
    );
  }
  return output.PlatformApplicationArn;
}

const exists = (arn: string) =>
  `The SNS platform application ${arn} already exists, and Notation can't confirm that this deployment created it. If an earlier deploy was interrupted, it may have made the application. Delete it in SNS and deploy again only if it is yours and has no endpoints that you need.`;

const setAttributes = async (
  PlatformApplicationArn: string,
  Attributes: Attributes,
): Promise<void> => {
  if (Object.keys(Attributes).length === 0) return;
  await change(() =>
    snsClient().setPlatformApplicationAttributes({
      PlatformApplicationArn,
      Attributes,
    }),
  );
};

/** SNS may not find a new application everywhere yet. */
async function disableNew(
  arn: string,
  context: ResourceOperationContext,
): Promise<void> {
  try {
    await setAttributes(arn, { Enabled: "false" });
  } catch (error) {
    if (matchError(error)?.kind !== "not found") throw error;
    throw waiting(`SNS to find the new platform application ${arn}`, context);
  }
}

const readAttributes = async (PlatformApplicationArn: string) =>
  (
    await readOrMissing(NAME, () =>
      snsClient().getPlatformApplicationAttributes({ PlatformApplicationArn }),
    )
  ).Attributes;
