// Checking level: untested
import * as v from "valibot";
import { resource, ResourceNotFoundError } from "@notation/resource";
import { iamClient } from "src/resources/utils/aws-clients";
import { confirmDelete, readError } from "./errors";
import { IAMUser } from "./iam-user";
import {
  publicPartValue,
  setStatus,
  statusValue,
  upload,
  userNameValue,
  type CredentialStatus,
} from "./user-credential";

export type IAMSSHPublicKeyKey = { UserName: string; SSHPublicKeyId: string };

export type IAMSSHPublicKeyUpdateParams = { Status?: CredentialStatus };

export type IAMSSHPublicKeySchema = {
  Key: IAMSSHPublicKeyKey;
  CreateParams: {
    UserName: string;
    SSHPublicKeyBody: string;
  } & IAMSSHPublicKeyUpdateParams;
  UpdateParams: IAMSSHPublicKeyUpdateParams;
  ReadResult: { Fingerprint?: string };
};

const NAME = "IAMSSHPublicKey";
const noun = "SSH public key";

const iamSSHPublicKey = resource<IAMSSHPublicKeySchema>({
  type: "aws/iam/IAMSSHPublicKey",
  provider: "@notation/aws/resources",
  deletes: "key ID, which Git clients use to sign in to CodeCommit",
  untested: true,
  readLagsCreate: true,
  // IAM refuses to delete a user that has an SSH public key.
  blocksDeleteOf: [IAMUser.type],
});

const iamSSHPublicKeySchema = iamSSHPublicKey.defineSchema({
  UserName: {
    propertyType: "param",
    presence: "required",
    secondaryKey: true,
    immutable: true,
    value: userNameValue(64),
  },
  /** The ID that IAM gives the key. Git clients use it as the user name. */
  SSHPublicKeyId: {
    propertyType: "computed",
    presence: "required",
    primaryKey: true,
    value: v.string(),
  },
  /** The public key, as `ssh-rsa` or PEM, with at least 2,048 bits. */
  SSHPublicKeyBody: {
    propertyType: "param",
    presence: "required",
    immutable: true,
    value: publicPartValue,
  },
  /** Whether the key works. Without it, deploy leaves the status as it is. */
  Status: { propertyType: "param", presence: "optional", value: statusValue },
  /** The MD5 digest of the key. */
  Fingerprint: {
    propertyType: "computed",
    presence: "optional",
    value: v.string(),
  },
} as const);

/**
 * Untested. Replacement is disabled. An SSH public key with which an IAM user
 * signs in to CodeCommit. IAM refuses a key that the user already has, and
 * deploy doesn't take that one over.
 *
 * Follows the blueprint `aws/iam/ssh-public-key` at version 1.0.0.
 */
export const IAMSSHPublicKey = iamSSHPublicKeySchema.defineOperations({
  create: async ({ UserName, SSHPublicKeyBody, Status }) => {
    const { SSHPublicKey } = await upload({ noun, UserName }, Status, () =>
      iamClient().uploadSSHPublicKey({ UserName, SSHPublicKeyBody }),
    );
    if (!SSHPublicKey?.SSHPublicKeyId) {
      throw new Error(
        `IAM didn't return the ID of the new SSH public key of ${UserName}. Check the user's keys before you deploy again.`,
      );
    }
    return { SSHPublicKeyId: SSHPublicKey.SSHPublicKeyId };
  },

  // The body is left out, because IAM can return the key in another form.
  read: async ({ UserName, SSHPublicKeyId }) => {
    const live = await readKey({ UserName, SSHPublicKeyId });
    return {
      UserName,
      SSHPublicKeyId,
      Status: live.Status as CredentialStatus,
      Fingerprint: live.Fingerprint,
    };
  },

  update: ({ UserName, SSHPublicKeyId }, _patch, { Status }) =>
    setStatus(
      { noun, UserName },
      Status,
      async () => (await readKey({ UserName, SSHPublicKeyId })).Status,
      (Status) =>
        iamClient().updateSSHPublicKey({ UserName, SSHPublicKeyId, Status }),
    ),

  delete: ({ UserName, SSHPublicKeyId }) =>
    confirmDelete(
      iamClient().deleteSSHPublicKey({ UserName, SSHPublicKeyId }),
      "Check the user in IAM, then try again.",
    ),

  rejectChange: (_previous, _desired, { replace }) =>
    replace
      ? `Replacing this ${NAME} would delete the key while Git clients still use it. Declare another key with a new ID, move them to it, and then remove this one.`
      : undefined,
});

export type IAMSSHPublicKeyInstance = InstanceType<typeof IAMSSHPublicKey>;

async function readKey(key: IAMSSHPublicKeyKey) {
  let output;
  try {
    output = await iamClient().getSSHPublicKey({ ...key, Encoding: "SSH" });
  } catch (error) {
    throw readError(NAME, error);
  }
  if (!output.SSHPublicKey) {
    throw new ResourceNotFoundError(`${NAME} was not found`);
  }
  return output.SSHPublicKey;
}
