// Checking level: standard
import * as v from "valibot";
import {
  isUnknownAfterApply,
  resource,
  ResourceDeletionRefusedError,
  sameValue,
} from "@notation/resource";
import type {
  DescribeUserPoolOutput,
  UpdateUserPoolInput,
} from "@notation/blueprints-aws-cognito-identity-provider";
import { tagsValue } from "src/resources/tags";
import {
  callError,
  createError,
  isNotFound,
  knownError,
  readError,
} from "src/resources/utils/cognito-errors";
import { optionalPackage } from "src/resources/utils/optional-package";
import {
  replaceTags,
  tagMap,
  tagsOfMap,
  type Tags,
} from "src/resources/utils/tags";
import { cognitoIdentityProviderClient } from "./client";
import { observedSettings, settingsToSend } from "src/resources/utils/settings";

const values = (
  await optionalPackage(
    "cognito-identity-provider",
    () =>
      import("@notation/blueprints-aws-cognito-identity-provider/user-pool"),
  )
).values;

const wholeNumber = (min: number, max: number) =>
  v.pipe(v.number(), v.integer(), v.minValue(min), v.maxValue(max));
const text = (min: number, max: number) =>
  v.pipe(v.string(), v.minLength(min), v.maxLength(max));
/** A message that has a place for the code. */
const codeMessage = (max: number) =>
  v.pipe(
    text(6, max),
    v.includes("{####}", "Expected {####} where the code goes"),
  );

const policies = v.strictObject({
  PasswordPolicy: v.optional(
    // Cognito decides what a rule that is left out means, so these are
    // required.
    v.strictObject({
      MinimumLength: wholeNumber(6, 99),
      RequireUppercase: v.boolean(),
      RequireLowercase: v.boolean(),
      RequireNumbers: v.boolean(),
      RequireSymbols: v.boolean(),
      PasswordHistorySize: v.optional(wholeNumber(0, 24)),
      TemporaryPasswordValidityDays: v.optional(wholeNumber(0, 365)),
    }),
  ),
  SignInPolicy: v.optional(
    v.strictObject({
      AllowedFirstAuthFactors: v.pipe(
        v.array(
          v.picklist(values["Policies.SignInPolicy.AllowedFirstAuthFactors"]),
        ),
        v.minLength(1),
      ),
    }),
  ),
});

const versionedTrigger = <const Version extends readonly [string, ...string[]]>(
  versions: Version,
) =>
  v.strictObject({
    LambdaVersion: v.picklist(versions),
    LambdaArn: v.string(),
  });

/** The ARNs of the functions that Cognito calls. */
const lambdaConfig = v.strictObject({
  PreSignUp: v.optional(v.string()),
  CustomMessage: v.optional(v.string()),
  PostConfirmation: v.optional(v.string()),
  PreAuthentication: v.optional(v.string()),
  PostAuthentication: v.optional(v.string()),
  DefineAuthChallenge: v.optional(v.string()),
  CreateAuthChallenge: v.optional(v.string()),
  VerifyAuthChallengeResponse: v.optional(v.string()),
  PreTokenGeneration: v.optional(v.string()),
  UserMigration: v.optional(v.string()),
  PreTokenGenerationConfig: v.optional(
    versionedTrigger(
      values["LambdaConfig.PreTokenGenerationConfig.LambdaVersion"],
    ),
  ),
  CustomSMSSender: v.optional(
    versionedTrigger(values["LambdaConfig.CustomSMSSender.LambdaVersion"]),
  ),
  CustomEmailSender: v.optional(
    versionedTrigger(values["LambdaConfig.CustomEmailSender.LambdaVersion"]),
  ),
  /** The key that encrypts what Cognito sends to a custom sender. */
  KMSKeyID: v.optional(v.string()),
  InboundFederation: v.optional(
    versionedTrigger(values["LambdaConfig.InboundFederation.LambdaVersion"]),
  ),
});

const verificationMessageTemplate = v.strictObject({
  SmsMessage: v.optional(codeMessage(140)),
  EmailMessage: v.optional(codeMessage(20_000)),
  EmailSubject: v.optional(text(1, 140)),
  EmailMessageByLink: v.optional(text(6, 20_000)),
  EmailSubjectByLink: v.optional(text(1, 140)),
  DefaultEmailOption: v.optional(
    v.picklist(values["VerificationMessageTemplate.DefaultEmailOption"]),
  ),
});

const userAttributeUpdateSettings = v.strictObject({
  AttributesRequireVerificationBeforeUpdate: v.array(
    v.picklist(
      values[
        "UserAttributeUpdateSettings.AttributesRequireVerificationBeforeUpdate"
      ],
    ),
  ),
});

const deviceConfiguration = v.strictObject({
  ChallengeRequiredOnNewDevice: v.boolean(),
  DeviceOnlyRememberedOnUserPrompt: v.boolean(),
});

const emailConfiguration = v.strictObject({
  SourceArn: v.optional(v.string()),
  ReplyToEmailAddress: v.optional(v.string()),
  EmailSendingAccount: v.optional(
    v.picklist(values["EmailConfiguration.EmailSendingAccount"]),
  ),
  From: v.optional(v.string()),
  ConfigurationSet: v.optional(v.string()),
});

const smsConfiguration = v.strictObject({
  SnsCallerArn: v.optional(v.string()),
  ExternalId: v.optional(v.string()),
  SnsRegion: v.optional(text(5, 32)),
  EumsSms: v.optional(
    v.strictObject({
      CallerArn: v.string(),
      ExternalId: v.optional(v.string()),
      OriginationIdentity: v.optional(v.string()),
      ConfigurationSetName: v.optional(v.string()),
      InEntityId: v.optional(v.string()),
      InTemplateId: v.optional(v.string()),
      Region: v.optional(text(5, 32)),
    }),
  ),
});

const adminCreateUserConfig = v.strictObject({
  /** Whether only an administrator can add users. */
  AllowAdminCreateUserOnly: v.boolean(),
  InviteMessageTemplate: v.optional(
    v.strictObject({
      SMSMessage: v.optional(text(6, 140)),
      EmailMessage: v.optional(text(6, 20_000)),
      EmailSubject: v.optional(text(1, 140)),
    }),
  ),
});

const attribute = v.strictObject({
  Name: v.pipe(
    text(1, 20),
    v.regex(
      /^(?!custom:|dev:)/,
      "Cognito adds custom: to the name itself. Leave it out",
    ),
  ),
  AttributeDataType: v.picklist(values["Schema[].AttributeDataType"]),
  Mutable: v.optional(v.boolean()),
  Required: v.optional(v.boolean()),
  NumberAttributeConstraints: v.optional(
    v.strictObject({
      MinValue: v.optional(v.string()),
      MaxValue: v.optional(v.string()),
    }),
  ),
  StringAttributeConstraints: v.optional(
    v.strictObject({
      MinLength: v.optional(v.string()),
      MaxLength: v.optional(v.string()),
    }),
  ),
});

const attributes = v.pipe(
  v.array(attribute),
  v.maxLength(50, "Expected at most 50 attributes"),
  v.check(
    (entries) =>
      new Set(entries.map(({ Name }) => Name)).size === entries.length,
    "Expected each attribute once",
  ),
);

const userPoolAddOns = v.strictObject({
  AdvancedSecurityMode: v.picklist(
    values["UserPoolAddOns.AdvancedSecurityMode"],
  ),
  AdvancedSecurityAdditionalFlows: v.optional(
    v.strictObject({
      CustomAuthMode: v.optional(
        v.picklist(
          values[
            "UserPoolAddOns.AdvancedSecurityAdditionalFlows.CustomAuthMode"
          ],
        ),
      ),
    }),
  ),
});

const grantTypes = v.array(
  v.picklist(values["DcrConfiguration.AuthenticatedGrantTypes"]),
);

const dcrConfiguration = v.strictObject({
  EnableStatus: v.picklist(values["DcrConfiguration.EnableStatus"]),
  OpenDcrEnabled: v.optional(v.boolean()),
  AuthenticatedGrantTypes: v.optional(grantTypes),
  OpenDcrGrantTypes: v.optional(grantTypes),
  AllowedScopes: v.optional(v.pipe(v.array(v.string()), v.maxLength(50))),
});

const accountRecoverySetting = v.strictObject({
  RecoveryMechanisms: v.pipe(
    v.array(
      v.strictObject({
        Priority: wholeNumber(1, 2),
        Name: v.picklist(
          values["AccountRecoverySetting.RecoveryMechanisms[].Name"],
        ),
      }),
    ),
    v.minLength(1),
    v.maxLength(2),
  ),
});

const keyConfiguration = v.strictObject({
  KeyType: v.picklist(values["KeyConfiguration.KeyType"]),
  KmsKeyArn: v.optional(v.string()),
});

const issuerConfiguration = v.strictObject({
  Type: v.picklist(values["IssuerConfiguration.Type"]),
});

const acrConfiguration = v.pipe(
  v.record(v.string(), v.strictObject({ AcrValue: text(1, 64) })),
  v.maxEntries(4, "Expected at most 4 levels"),
);

const usernameConfiguration = v.strictObject({ CaseSensitive: v.boolean() });

/** What an update resets when the request leaves it out. */
export type CognitoUserPoolSettings = {
  Policies?: v.InferOutput<typeof policies>;
  DeletionProtection?: "ACTIVE" | "INACTIVE";
  LambdaConfig?: v.InferOutput<typeof lambdaConfig>;
  AutoVerifiedAttributes?: (typeof values)["AutoVerifiedAttributes"][number][];
  VerificationMessageTemplate?: v.InferOutput<
    typeof verificationMessageTemplate
  >;
  SmsAuthenticationMessage?: string;
  MfaConfiguration?: (typeof values)["MfaConfiguration"][number];
  UserAttributeUpdateSettings?: v.InferOutput<
    typeof userAttributeUpdateSettings
  >;
  DeviceConfiguration?: v.InferOutput<typeof deviceConfiguration>;
  EmailConfiguration?: v.InferOutput<typeof emailConfiguration>;
  SmsConfiguration?: v.InferOutput<typeof smsConfiguration>;
  AdminCreateUserConfig?: v.InferOutput<typeof adminCreateUserConfig>;
  UserPoolAddOns?: v.InferOutput<typeof userPoolAddOns>;
  DcrConfiguration?: v.InferOutput<typeof dcrConfiguration>;
  AccountRecoverySetting?: v.InferOutput<typeof accountRecoverySetting>;
  UserPoolTier?: (typeof values)["UserPoolTier"][number];
  KeyConfiguration?: v.InferOutput<typeof keyConfiguration>;
  IssuerConfiguration?: v.InferOutput<typeof issuerConfiguration>;
  AcrConfiguration?: v.InferOutput<typeof acrConfiguration>;
};

type Attribute = v.InferOutput<typeof attribute>;

export type CognitoUserPoolUpdateParams = CognitoUserPoolSettings & {
  PoolName: string;
  Schema?: Attribute[];
  Tags?: Tags;
};

export type CognitoUserPoolCreateParams = CognitoUserPoolUpdateParams & {
  AliasAttributes?: (typeof values)["AliasAttributes"][number][];
  UsernameAttributes?: (typeof values)["UsernameAttributes"][number][];
  UsernameConfiguration?: v.InferOutput<typeof usernameConfiguration>;
};

export type CognitoUserPoolSchema = {
  Key: { Id: string };
  CreateParams: CognitoUserPoolCreateParams;
  UpdateParams: CognitoUserPoolUpdateParams;
  ReadResult: { Arn: string };
};

const cognitoUserPool = resource<CognitoUserPoolSchema>({
  type: "aws/cognito-identity-provider/CognitoUserPool",
  provider: "@notation/aws/resources/cognito-identity-provider",
  deletes: "users, groups and app clients",
  // The blueprint allows this long for a change to apply to all requests.
  readLag: 70,
});

const fixedAtCreate = (what: string) => () =>
  `Cognito can't change ${what} of a user pool, and a new pool would have none of the users. Set it back to keep this pool. To change it, declare another pool with its own ID, and move the users to it.`;

const cognitoUserPoolSchema = cognitoUserPool.defineSchema({
  Id: {
    propertyType: "computed",
    presence: "required",
    primaryKey: true,
    value: v.string(),
  },
  Arn: {
    propertyType: "computed",
    presence: "required",
    immutable: true,
    value: v.string(),
  },
  /** Cognito allows several pools with the same name. */
  PoolName: {
    propertyType: "param",
    presence: "required",
    value: v.pipe(
      v.string(),
      v.regex(
        /^[\w\s+=,.@-]{1,128}$/,
        "Expected 1 to 128 letters, digits, spaces and _ + = , . @ -",
      ),
    ),
  },
  /** The rules for passwords, and the first step of a sign-in. */
  Policies: { propertyType: "param", presence: "optional", value: policies },
  /** Whether Cognito refuses to delete the pool. */
  DeletionProtection: {
    propertyType: "param",
    presence: "optional",
    value: v.picklist(values.DeletionProtection),
  },
  LambdaConfig: {
    propertyType: "param",
    presence: "optional",
    value: lambdaConfig,
  },
  /** The attributes for which Cognito sends a code to a new user. */
  AutoVerifiedAttributes: {
    propertyType: "param",
    presence: "optional",
    value: v.array(v.picklist(values.AutoVerifiedAttributes)),
  },
  /** The attributes with which a user can sign in besides the username. */
  AliasAttributes: {
    propertyType: "param",
    presence: "optional",
    immutable: true,
    value: v.array(v.picklist(values.AliasAttributes)),
    rejectReplace: fixedAtCreate("the AliasAttributes"),
  },
  /** The attributes with which a user signs up instead of a username. */
  UsernameAttributes: {
    propertyType: "param",
    presence: "optional",
    immutable: true,
    value: v.array(v.picklist(values.UsernameAttributes)),
    rejectReplace: fixedAtCreate("the UsernameAttributes"),
  },
  UsernameConfiguration: {
    propertyType: "param",
    presence: "optional",
    immutable: true,
    value: usernameConfiguration,
    rejectReplace: fixedAtCreate("the UsernameConfiguration"),
  },
  VerificationMessageTemplate: {
    propertyType: "param",
    presence: "optional",
    value: verificationMessageTemplate,
  },
  SmsAuthenticationMessage: {
    propertyType: "param",
    presence: "optional",
    value: codeMessage(140),
  },
  /** Cognito turns on an authenticator app or passkeys with another call. */
  MfaConfiguration: {
    propertyType: "param",
    presence: "optional",
    value: v.picklist(values.MfaConfiguration),
  },
  UserAttributeUpdateSettings: {
    propertyType: "param",
    presence: "optional",
    value: userAttributeUpdateSettings,
  },
  DeviceConfiguration: {
    propertyType: "param",
    presence: "optional",
    value: deviceConfiguration,
  },
  EmailConfiguration: {
    propertyType: "param",
    presence: "optional",
    value: emailConfiguration,
  },
  /** Once it is set, Cognito can't turn SMS off for the pool. */
  SmsConfiguration: {
    propertyType: "param",
    presence: "optional",
    value: smsConfiguration,
  },
  AdminCreateUserConfig: {
    propertyType: "param",
    presence: "optional",
    value: adminCreateUserConfig,
  },
  /**
   * Custom attributes, and standard attributes with other settings. Cognito
   * can add a custom attribute later, but can't change or remove any.
   */
  Schema: { propertyType: "param", presence: "optional", value: attributes },
  UserPoolAddOns: {
    propertyType: "param",
    presence: "optional",
    value: userPoolAddOns,
  },
  /** Lets apps register their own clients. */
  DcrConfiguration: {
    propertyType: "param",
    presence: "optional",
    value: dcrConfiguration,
  },
  AccountRecoverySetting: {
    propertyType: "param",
    presence: "optional",
    value: accountRecoverySetting,
  },
  /** The plan, which decides the features and the price of each user. */
  UserPoolTier: {
    propertyType: "param",
    presence: "optional",
    value: v.picklist(values.UserPoolTier),
  },
  KeyConfiguration: {
    propertyType: "param",
    presence: "optional",
    value: keyConfiguration,
  },
  IssuerConfiguration: {
    propertyType: "param",
    presence: "optional",
    value: issuerConfiguration,
  },
  AcrConfiguration: {
    propertyType: "param",
    presence: "optional",
    value: acrConfiguration,
  },
  Tags: {
    propertyType: "param",
    presence: "optional",
    value: tagsValue,
    default: {},
  },
} as const);

const SETTINGS = [
  "Policies",
  "DeletionProtection",
  "LambdaConfig",
  "AutoVerifiedAttributes",
  "VerificationMessageTemplate",
  "SmsAuthenticationMessage",
  "MfaConfiguration",
  "UserAttributeUpdateSettings",
  "DeviceConfiguration",
  "EmailConfiguration",
  "SmsConfiguration",
  "AdminCreateUserConfig",
  "UserPoolAddOns",
  "DcrConfiguration",
  "AccountRecoverySetting",
  "UserPoolTier",
  "KeyConfiguration",
  "IssuerConfiguration",
  "AcrConfiguration",
] as const;

// Fails to compile if an update resets a field that isn't in the list.
type Sent =
  (typeof SETTINGS)[number] | "UserPoolId" | "PoolName" | "UserPoolTags";
// Cognito no longer uses these. VerificationMessageTemplate replaces them.
type Unused =
  | "SmsVerificationMessage"
  | "EmailVerificationMessage"
  | "EmailVerificationSubject";
true satisfies [Exclude<keyof UpdateUserPoolInput, Sent | Unused>] extends [
  never,
]
  ? true
  : false;

/**
 * A user pool, which stores the users of an app and signs them in. Cognito
 * assigns the ID, and deploy never takes over a pool that it didn't create.
 * Delete succeeds when the pool is already gone. Cognito refuses it while
 * DeletionProtection is ACTIVE or the pool has a domain.
 *
 * An update resets each setting that it leaves out, so deploy sends the live
 * value of the settings that config doesn't set.
 *
 * Follows the blueprint `aws/cognito-identity-provider/user-pool` at version 1.0.0.
 */
export const CognitoUserPool = cognitoUserPoolSchema.defineOperations({
  create: async (params) => {
    const { Tags, ...settings } = params;
    try {
      const { UserPool } = await cognitoIdentityProviderClient().createUserPool(
        {
          ...settings,
          Schema: params.Schema?.length ? params.Schema : undefined,
          UserPoolTags: tagMap(Tags),
        },
      );
      if (!UserPool?.Id) {
        throw new Error(
          "Create did not return the ID of the user pool. Check Cognito before you deploy again.",
        );
      }
      return { Id: UserPool.Id };
    } catch (error) {
      throw createError(error);
    }
  },

  // The fields that an update can't change are left out. They can't drift.
  read: async ({ Id }, _context, params) => {
    const live = await describe(Id);
    const names = attributeNames(live);
    return {
      Id,
      Arn: live.Arn,
      PoolName: live.Name,
      ...observedSettings(SETTINGS, settingsOf(live), params),
      // The live definition of an attribute has members that config can leave
      // out. Only its name is compared, because Cognito can't change the rest.
      ...(params?.Schema && {
        Schema: params.Schema.filter((entry) => names.has(entry.Name)),
      }),
      Tags: tagsOfMap(live.UserPoolTags),
    };
  },

  update: async ({ Id: UserPoolId }, patch, params) => {
    const cognito = cognitoIdentityProviderClient();
    const live = await describe(UserPoolId);
    const wanted = params.Tags ?? {};
    try {
      if (
        Object.keys(patch).some((name) => !["Schema", "Tags"].includes(name))
      ) {
        await cognito.updateUserPool({
          ...settingsToSend(SETTINGS, settingsOf(live), patch, params),
          UserPoolId,
          PoolName: params.PoolName,
          UserPoolTags: tagMap(wanted),
        });
      }
      if ("Schema" in patch) {
        const names = attributeNames(live);
        const added = (params.Schema ?? []).filter(
          (entry) => !names.has(entry.Name),
        );
        // Cognito takes up to 25 in a call.
        for (let start = 0; start < added.length; start += 25) {
          await cognito.addCustomAttributes({
            UserPoolId,
            CustomAttributes: added.slice(start, start + 25),
          });
        }
      }
      if ("Tags" in patch) {
        const ResourceArn = live.Arn;
        await replaceTags(tagsOfMap(live.UserPoolTags), wanted, {
          untag: (TagKeys) => cognito.untagResource({ ResourceArn, TagKeys }),
          tag: (Tags) => cognito.tagResource({ ResourceArn, Tags }),
        });
      }
    } catch (error) {
      throw callError(error);
    }
  },

  // Never turns off DeletionProtection, and never deletes the domain.
  delete: async ({ Id }) => {
    try {
      await cognitoIdentityProviderClient().deleteUserPool({ UserPoolId: Id });
    } catch (error) {
      if (isNotFound(error)) return;
      if (knownError(error)?.kind !== "retry") {
        const reason = await refusal(Id).catch(() => undefined);
        if (reason) {
          throw new ResourceDeletionRefusedError(reason, { cause: error });
        }
      }
      throw callError(error);
    }
  },

  rejectChange: (previous, desired, { replace }) => {
    if (replace) {
      return "Replacing this CognitoUserPool permanently deletes its users, groups and app clients.";
    }
    if (!desired || isUnknownAfterApply(desired.Schema)) return undefined;
    return rejectAttributes(previous.Schema ?? [], desired.Schema ?? []);
  },
});

export type CognitoUserPoolInstance = InstanceType<typeof CognitoUserPool>;

type LiveUserPool = DescribeUserPoolOutput["UserPool"];

/** The attributes that every pool has. Cognito can't change them later. */
const STANDARD_ATTRIBUTES = new Set([
  "address",
  "birthdate",
  "email",
  "email_verified",
  "family_name",
  "gender",
  "given_name",
  "locale",
  "middle_name",
  "name",
  "nickname",
  "phone_number",
  "phone_number_verified",
  "picture",
  "preferred_username",
  "profile",
  "sub",
  "updated_at",
  "website",
  "zoneinfo",
]);

function rejectAttributes(
  previous: Attribute[],
  desired: Attribute[],
): string | undefined {
  for (const entry of previous) {
    const next = desired.find(({ Name }) => Name === entry.Name);
    if (!next) {
      return `Cognito can't remove the attribute ${entry.Name} from a user pool. Put it back in Schema.`;
    }
    if (!sameValue(entry, next)) {
      return `Cognito can't change the attribute ${entry.Name} of a user pool. Set it back in Schema, or add an attribute with another name.`;
    }
  }
  for (const { Name } of desired) {
    if (previous.some((entry) => entry.Name === Name)) continue;
    if (STANDARD_ATTRIBUTES.has(Name)) {
      return `Cognito can only set the standard attribute ${Name} when it creates the user pool. Remove it from Schema.`;
    }
  }
  return undefined;
}

/** The names of the attributes, without the prefix of a custom one. */
const attributeNames = (live: LiveUserPool): Set<string> =>
  new Set(
    (live.SchemaAttributes ?? []).map(({ Name }) =>
      (Name ?? "").replace(/^custom:/, ""),
    ),
  );

/**
 * The live settings in the form that an update takes. Cognito still returns
 * UnusedAccountValidityDays, but no longer uses it.
 */
function settingsOf(live: LiveUserPool): CognitoUserPoolSettings {
  const { UnusedAccountValidityDays: _, ...admin } =
    live.AdminCreateUserConfig ?? {};
  return {
    ...live,
    AdminCreateUserConfig: live.AdminCreateUserConfig && admin,
    // The live objects have optional members that config requires.
  } as CognitoUserPoolSettings;
}

/** Why Cognito refuses to delete the pool, if the pool shows a reason. */
async function refusal(Id: string): Promise<string | undefined> {
  const live = await describe(Id);
  if (live.DeletionProtection === "ACTIVE") {
    return `The user pool ${Id} has deletion protection. To delete the pool and its users, set DeletionProtection to "INACTIVE" and deploy, then try again.`;
  }
  const domain = live.CustomDomain || live.Domain;
  return domain
    ? `The user pool ${Id} still has the domain ${domain}, which this deploy didn't delete. Delete the domain in Cognito if no app needs it, then try again.`
    : undefined;
}

async function describe(Id: string): Promise<LiveUserPool> {
  try {
    const { UserPool } = await cognitoIdentityProviderClient().describeUserPool(
      { UserPoolId: Id },
    );
    return UserPool;
  } catch (error) {
    throw readError(error, "CognitoUserPool");
  }
}
