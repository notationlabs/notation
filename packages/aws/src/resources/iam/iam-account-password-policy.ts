// Checking level: untested
import * as v from "valibot";
import { resource, ResourceNotFoundError } from "@notation/resource";
import { getAwsAccountId } from "src/resources/context";
import { iamClient } from "src/resources/utils/aws-clients";
import { change, orMissing } from "src/resources/utils/calls";
import { observedSettings } from "src/resources/utils/settings";
import {
  explainUnsetSettings,
  unsetSettings,
} from "src/resources/utils/unset-settings";
import { confirmDelete, createError, readError } from "./errors";

export type IAMAccountPasswordPolicyKey = { AccountId: string };

export type IAMAccountPasswordPolicyUpdateParams = {
  MinimumPasswordLength?: number;
  RequireSymbols?: boolean;
  RequireNumbers?: boolean;
  RequireUppercaseCharacters?: boolean;
  RequireLowercaseCharacters?: boolean;
  AllowUsersToChangePassword?: boolean;
  MaxPasswordAge?: number;
  PasswordReusePrevention?: number;
  HardExpiry?: boolean;
};

export type IAMAccountPasswordPolicySchema = {
  Key: IAMAccountPasswordPolicyKey;
  CreateParams: IAMAccountPasswordPolicyUpdateParams;
  UpdateParams: IAMAccountPasswordPolicyUpdateParams;
  ReadResult: {};
};

type Settings = IAMAccountPasswordPolicyUpdateParams;

const NAME = "IAMAccountPasswordPolicy";

const iamAccountPasswordPolicy = resource<IAMAccountPasswordPolicySchema>({
  type: "aws/iam/IAMAccountPasswordPolicy",
  provider: "@notation/aws/resources",
  deletes: "password rules that you set for the IAM users of the account",
  untested: true,
  readLagsCreate: true,
});

const flag = {
  propertyType: "param",
  presence: "optional",
  value: v.boolean(),
} as const;

const whole = (min: number, max: number) =>
  v.pipe(v.number(), v.integer(), v.minValue(min), v.maxValue(max));

const iamAccountPasswordPolicySchema = iamAccountPasswordPolicy.defineSchema({
  /** The AWS account, which has at most one policy of its own. */
  AccountId: {
    propertyType: "computed",
    presence: "required",
    primaryKey: true,
    value: v.string(),
  },
  /** The shortest password that IAM accepts. A new policy has 6 without it. */
  MinimumPasswordLength: {
    propertyType: "param",
    presence: "optional",
    value: whole(6, 128),
  },
  RequireSymbols: flag,
  RequireNumbers: flag,
  RequireUppercaseCharacters: flag,
  RequireLowercaseCharacters: flag,
  /** Whether IAM users can change their own passwords in the console. */
  AllowUsersToChangePassword: flag,
  /** The days until a password expires. Without it, passwords don't expire. */
  MaxPasswordAge: {
    propertyType: "param",
    presence: "optional",
    value: whole(1, 1095),
  },
  /** How many earlier passwords a user can't use again. */
  PasswordReusePrevention: {
    propertyType: "param",
    presence: "optional",
    value: whole(1, 24),
  },
  /**
   * Whether a user whose password has expired is locked out of the console until
   * an administrator sets a new one.
   */
  HardExpiry: flag,
} as const);

const SETTINGS = [
  "MinimumPasswordLength",
  "RequireSymbols",
  "RequireNumbers",
  "RequireUppercaseCharacters",
  "RequireLowercaseCharacters",
  "AllowUsersToChangePassword",
  "MaxPasswordAge",
  "PasswordReusePrevention",
  "HardExpiry",
] as const satisfies (keyof Settings)[];

/**
 * Untested. Replacement is disabled. The rules for the passwords of the IAM
 * users in the AWS account. Create fails when the account has a policy, and
 * deploy doesn't take it over. If someone sets one between the read and the
 * create, deploy overwrites it. Delete brings back the default policy of AWS.
 *
 * Follows the blueprint `aws/iam/account-password-policy` at version 1.0.0.
 */
export const IAMAccountPasswordPolicy =
  iamAccountPasswordPolicySchema.defineOperations({
    create: async (params) => {
      const AccountId = await getAwsAccountId();
      // UpdateAccountPasswordPolicy overwrites the policy that the account has.
      if (await orMissing(readPolicy())) {
        throw new Error(
          "Refusing to take over the existing password policy of the AWS account. An interrupted deploy can have made it. Copy the rules that you need into your code, delete the policy in IAM, and deploy again.",
        );
      }
      try {
        await iamClient().updateAccountPasswordPolicy(settingsOf(params));
      } catch (error) {
        throw createError(error);
      }
      return { AccountId };
    },

    read: async ({ AccountId }, _context, params) => ({
      AccountId,
      ...observedSettings<Settings>(SETTINGS, await readPolicy(), params),
    }),

    // Each update replaces the whole policy, and a setting that it leaves out
    // gets its default, such as 6 characters.
    update: async (_key, patch, params) => {
      const kept = unsetSettings(patch, params, await readPolicy(), [
        ...SETTINGS,
      ]);
      try {
        await change(() =>
          iamClient().updateAccountPasswordPolicy({
            ...kept,
            ...settingsOf(params),
          }),
        );
      } catch (error) {
        throw explainUnsetSettings(error, kept);
      }
    },

    delete: () =>
      confirmDelete(
        iamClient().deleteAccountPasswordPolicy({}),
        "Check the password policy in IAM, then try again.",
      ),
  });

export type IAMAccountPasswordPolicyInstance = InstanceType<
  typeof IAMAccountPasswordPolicy
>;

/** The settings that have a value. */
const settingsOf = (from: Settings): Settings =>
  Object.fromEntries(
    SETTINGS.flatMap((name) =>
      from[name] === undefined ? [] : [[name, from[name]]],
    ),
  );

async function readPolicy(): Promise<Settings> {
  let output;
  try {
    output = await iamClient().getAccountPasswordPolicy({});
  } catch (error) {
    throw readError(NAME, error);
  }
  const policy = output.PasswordPolicy;
  if (!policy) throw new ResourceNotFoundError(`${NAME} was not found`);
  return {
    ...settingsOf(policy as Settings),
    // 0 stands for no limit, but an update doesn't accept it.
    MaxPasswordAge: policy.MaxPasswordAge || undefined,
    PasswordReusePrevention: policy.PasswordReusePrevention || undefined,
  };
}
