// Checking level: untested
import * as v from "valibot";
import {
  resource,
  ResourceCreationUnknownError,
  ResourceNotFoundError,
} from "@notation/resource";
import type { ListAccessKeysOutput } from "@notation/blueprints-aws-iam";
import { iamClient } from "src/resources/utils/aws-clients";
import { mapToStandardError } from "src/resources/utils/errors";
import { confirmDelete, createError, readError } from "./errors";
import { IAMUser } from "./iam-user";

export type IAMAccessKeyKey = { UserName: string; AccessKeyId: string };

export type IAMAccessKeyUpdateParams = { Status?: "Active" | "Inactive" };

export type IAMAccessKeySchema = {
  Key: IAMAccessKeyKey;
  CreateParams: { UserName: string } & IAMAccessKeyUpdateParams;
  UpdateParams: IAMAccessKeyUpdateParams;
  ReadResult: {};
};

const iamAccessKey = resource<IAMAccessKeySchema>({
  type: "aws/iam/IAMAccessKey",
  provider: "@notation/aws/resources",
  deletes: "access key, which every app that uses it needs",
  untested: true,
  readLagsCreate: true,
  // IAM refuses to delete a user that has an access key.
  blocksDeleteOf: [IAMUser.type],
});

const iamAccessKeySchema = iamAccessKey.defineSchema({
  /**
   * The user that the key belongs to. It is required, because IAM otherwise
   * makes a key for the user, or the root user, whose key signs the request.
   */
  UserName: {
    propertyType: "param",
    presence: "required",
    secondaryKey: true,
    immutable: true,
    value: v.pipe(
      v.string(),
      v.regex(
        /^[\w+=,.@-]{1,128}$/,
        "Expected 1 to 128 letters, digits and _ + = , . @ -",
      ),
    ),
  },
  /** The public part of the key. */
  AccessKeyId: {
    propertyType: "computed",
    presence: "required",
    primaryKey: true,
    value: v.string(),
  },
  /**
   * Whether the key works. Without it, deploy leaves the status as it is, so a
   * key that someone deactivated stays inactive.
   */
  Status: {
    propertyType: "param",
    presence: "optional",
    value: v.picklist(["Active", "Inactive"]),
  },
  /** The secret part of the key. IAM returns it only when it makes the key. */
  SecretAccessKey: { propertyType: "credential", value: v.string() },
} as const);

/**
 * Untested. Replacement is disabled. A long-term access key of an IAM user. Its
 * secret is the credential `SecretAccessKey`, which another resource takes with
 * `key.credentials.SecretAccessKey`. State never holds the secret.
 *
 * IAM can't return the secret again, or issue another one for the same key. So
 * the resource that stores the secret has to be created in the same deploy as
 * the key.
 *
 * Follows the blueprint `aws/iam/access-key` at version 1.0.0.
 */
export const IAMAccessKey = iamAccessKeySchema.defineOperations({
  create: async ({ UserName, Status }) => {
    // IAM makes every key active. Refusing this also keeps deploy from making a
    // new, active key for an inactive one that someone deleted.
    if (Status === "Inactive") {
      throw new Error(
        `IAM can't create an inactive access key for ${UserName}. If the key was deleted outside Notation, remove it from your code.`,
      );
    }
    let output;
    try {
      output = await iamClient().createAccessKey({ UserName });
    } catch (error) {
      const mapped = createError(error);
      if (!ResourceCreationUnknownError.is(mapped)) throw mapped;
      throw new ResourceCreationUnknownError(
        `${mapped.message.replace(/\.$/, "")}. If IAM created an access key for the user ${UserName}, its secret is lost. The next deploy creates another key. Delete each active key of this user that no app and no deployment uses.`,
        { cause: mapped },
      );
    }
    const { AccessKeyId, SecretAccessKey } = output.AccessKey;
    if (!AccessKeyId || !SecretAccessKey) {
      throw new Error(
        `IAM didn't return the whole access key of the user ${UserName}. Check the user's keys before you deploy again.`,
      );
    }
    return { AccessKeyId, SecretAccessKey };
  },

  rotateManually: {
    SecretAccessKey:
      "IAM can't return the secret of an access key again, or issue another one for it. If you don't have the secret, declare another IAMAccessKey with a new ID, use that one, and then remove this one.",
  },

  read: async (key) => ({
    UserName: key.UserName,
    AccessKeyId: key.AccessKeyId,
    Status: (await findKey(key)).Status as IAMAccessKeyUpdateParams["Status"],
  }),

  update: async (key, _patch, { Status }) => {
    if (!Status) return;
    const live = await findKey(key);
    if (live.Status === "Expired") {
      throw new Error(
        `IAM reports the access key ${key.AccessKeyId} as Expired, and Notation doesn't change the status of such a key. Declare another IAMAccessKey with a new ID, use that one, and then remove this one.`,
      );
    }
    try {
      await iamClient().updateAccessKey({
        UserName: key.UserName,
        AccessKeyId: key.AccessKeyId,
        Status,
      });
    } catch (error) {
      throw mapToStandardError(error);
    }
  },

  delete: ({ UserName, AccessKeyId }) =>
    confirmDelete(
      iamClient().deleteAccessKey({ UserName, AccessKeyId }),
      "Check the user in IAM, then try again.",
    ),

  rejectChange: (_previous, _desired, { replace }) =>
    replace
      ? "Replacing this IAMAccessKey would delete the key while apps still use it. Declare another key with a new ID, move the apps to it, and then remove this one."
      : undefined,
});

export type IAMAccessKeyInstance = InstanceType<typeof IAMAccessKey>;

/** IAM has no call that reads one key, so this goes through the user's keys. */
async function findKey({ UserName, AccessKeyId }: IAMAccessKeyKey) {
  let Marker: string | undefined;
  do {
    let page: ListAccessKeysOutput;
    try {
      page = await iamClient().listAccessKeys({ UserName, Marker });
    } catch (error) {
      throw readError("IAMAccessKey", error);
    }
    const found = page.AccessKeyMetadata.find(
      (entry) => entry.AccessKeyId === AccessKeyId,
    );
    if (found) return found;
    if (page.IsTruncated && !page.Marker) {
      throw new Error(`IAM returned only some access keys of ${UserName}`);
    }
    Marker = page.IsTruncated ? page.Marker : undefined;
  } while (Marker);
  throw new ResourceNotFoundError("IAMAccessKey was not found");
}
