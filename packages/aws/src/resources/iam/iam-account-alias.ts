// Checking level: untested
import * as v from "valibot";
import { matchError } from "@notation/blueprints-core";
import { resource, ResourceNotFoundError } from "@notation/resource";
import { getAwsAccountId } from "src/resources/context";
import { iamClient } from "src/resources/utils/aws-clients";
import { change } from "src/resources/utils/calls";
import { confirmDelete, createError } from "./errors";

export type IAMAccountAliasKey = { AccountId: string };

export type IAMAccountAliasUpdateParams = { AccountAlias: string };

export type IAMAccountAliasSchema = {
  Key: IAMAccountAliasKey;
  CreateParams: IAMAccountAliasUpdateParams;
  UpdateParams: IAMAccountAliasUpdateParams;
  ReadResult: {};
};

const iamAccountAlias = resource<IAMAccountAliasSchema>({
  type: "aws/iam/IAMAccountAlias",
  provider: "@notation/aws/resources",
  deletes: "sign-in address, which another AWS account can then take",
  untested: true,
  readLagsCreate: true,
});

const iamAccountAliasSchema = iamAccountAlias.defineSchema({
  /** The AWS account, which has at most one alias. */
  AccountId: {
    propertyType: "computed",
    presence: "required",
    primaryKey: true,
    value: v.string(),
  },
  /** The name in the sign-in address. No other AWS account can have it. */
  AccountAlias: {
    propertyType: "param",
    presence: "required",
    value: v.pipe(
      v.string(),
      v.regex(
        /^[a-z0-9]([a-z0-9]|-(?!-)){1,61}[a-z0-9]$/,
        "Expected 3 to 63 lowercase letters, digits and single hyphens, with no hyphen at the start or the end",
      ),
      v.check((alias) => !/^\d{12}$/.test(alias), "It can't be 12 digits"),
    ),
  },
} as const);

/**
 * Untested. Replacement is disabled. The alias of the AWS account, which is part
 * of its sign-in address. Create fails when the account has an alias, and deploy
 * doesn't take it over. If someone sets one between the read and the create,
 * deploy replaces it. A change of the alias ends the old sign-in address. Delete
 * removes only the alias that deploy set.
 *
 * Follows the blueprint `aws/iam/account-alias` at version 1.0.0.
 */
export const IAMAccountAlias = iamAccountAliasSchema.defineOperations({
  create: async ({ AccountAlias }) => {
    const AccountId = await getAwsAccountId();
    // CreateAccountAlias replaces the alias that the account has.
    const existing = await findAlias();
    if (existing !== undefined) {
      throw new Error(
        `Refusing to take over the alias ${existing} of the AWS account. An interrupted deploy can have made it. If nobody needs its sign-in address, delete it in IAM and deploy again.`,
      );
    }
    try {
      await iamClient().createAccountAlias({ AccountAlias });
    } catch (error) {
      throw aliasError(AccountAlias, createError(error));
    }
    return { AccountId };
  },

  read: async ({ AccountId }) => {
    const AccountAlias = await findAlias();
    if (AccountAlias === undefined) {
      throw new ResourceNotFoundError("IAMAccountAlias was not found");
    }
    return { AccountId, AccountAlias };
  },

  update: async (_key, _patch, { AccountAlias }) => {
    // A call whose answer was lost has already set it.
    if ((await findAlias()) === AccountAlias) return;
    try {
      await change(() => iamClient().createAccountAlias({ AccountAlias }));
    } catch (error) {
      throw aliasError(AccountAlias, error);
    }
  },

  // IAM takes the alias to delete, so this can't remove one that someone else
  // has set since.
  delete: (_key, { AccountAlias }) =>
    confirmDelete(
      iamClient().deleteAccountAlias({ AccountAlias }),
      "Check the alias in IAM, then try again.",
    ),
});

export type IAMAccountAliasInstance = InstanceType<typeof IAMAccountAlias>;

async function findAlias(): Promise<string | undefined> {
  const { AccountAliases } = await change(() =>
    iamClient().listAccountAliases({}),
  );
  return AccountAliases?.[0];
}

/** Adds what to do about an alias that is taken. */
function aliasError(AccountAlias: string, error: unknown): unknown {
  if (matchError(error)?.kind !== "already exists") return error;
  return new Error(
    `The alias ${AccountAlias} is taken, probably by another AWS account. Choose another one. ${(error as Error).message}`,
    { cause: error },
  );
}
