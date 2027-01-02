// Checking level: untested
import * as v from "valibot";
import { resource, ResourceNotFoundError } from "@notation/resource";
import { matchError } from "@notation/blueprints-core";
import { orMissing } from "src/resources/utils/calls";
import { mapToStandardCreateError } from "src/resources/utils/errors";
import { transferFamilyClient } from "./client";
import {
  describeUser,
  remove,
  serverId,
  userName,
  type UserKey,
} from "./shared";
import { TransferFamilyUser } from "./transfer-family-user";

export type TransferFamilySshPublicKeySchema = {
  Key: UserKey & { SshPublicKeyId: string };
  CreateParams: UserKey & { SshPublicKeyBody: string };
  UpdateParams: {};
  ReadResult: {};
};

const transferFamilySshPublicKey = resource<TransferFamilySshPublicKeySchema>({
  type: "aws/transfer/TransferFamilySshPublicKey",
  provider: "@notation/aws/resources/transfer",
  // Deploy can import the same key again.
  deletes: false,
  untested: true,
  // The key is a part of the user, and DeleteUser removes it too.
  blocksDeleteOf: [TransferFamilyUser.type],
});

const ROTATE =
  "Declare another key with its own ID, and remove this one after the client uses the new key.";

const key = {
  propertyType: "param",
  presence: "required",
  immutable: true,
} as const;

const transferFamilySshPublicKeySchema =
  transferFamilySshPublicKey.defineSchema({
    ServerId: { ...key, secondaryKey: true, value: serverId },
    UserName: { ...key, secondaryKey: true, value: userName },
    /** The public key, such as the text of the file `id_ed25519.pub`. */
    SshPublicKeyBody: {
      ...key,
      value: v.pipe(
        v.string(),
        v.maxLength(2048),
        v.regex(
          /^\s*(ssh|ecdsa)-[a-z0-9-]+[ \t]+[A-Za-z0-9+/]+={0,3}(\s*|[ \t]+[\S \t]*\s*)$/,
          "Expected a public key in the format of OpenSSH, such as ssh-ed25519 AAAA…",
        ),
      ),
      rejectReplace: () => `AWS can't change a key. ${ROTATE}`,
    },
    SshPublicKeyId: {
      propertyType: "computed",
      presence: "required",
      primaryKey: true,
      value: v.string(),
    },
  } as const);

/** The type and the data of a public key, without the comment after them. */
const material = (body: string) =>
  body.trim().split(/\s+/).slice(0, 2).join(" ");

/**
 * Untested. Replacement is disabled. A public key with which a user of a
 * Transfer Family server signs in. Create fails when the user already has the
 * key. Delete succeeds when the key or the user is already gone.
 *
 * Follows the blueprint `aws/transfer/ssh-public-key` at version 1.0.0.
 */
export const TransferFamilySshPublicKey =
  transferFamilySshPublicKeySchema.defineOperations({
    create: async ({ ServerId, UserName, SshPublicKeyBody }) => {
      const user = { ServerId, UserName };
      const live = await orMissing(describeUser(user));
      if (!live) {
        throw new Error(
          `The server ${ServerId} has no user ${UserName}. Create the user first.`,
        );
      }
      const wanted = material(SshPublicKeyBody);
      const same = live.SshPublicKeys?.find(
        (entry) => material(entry.SshPublicKeyBody) === wanted,
      );
      if (same) {
        throw new Error(
          `The user ${UserName} already has this key as ${same.SshPublicKeyId}, and Notation can't confirm that this deployment imported it. If you changed the ID of the resource in your code, change it back. Otherwise, delete the key in Transfer Family and deploy again.`,
        );
      }
      const transferFamily = transferFamilyClient();
      try {
        const { SshPublicKeyId } = await transferFamily.importSshPublicKey({
          ...user,
          SshPublicKeyBody,
        });
        if (!SshPublicKeyId) {
          throw new Error(
            `AWS returned no SshPublicKeyId. Check the keys of the user ${UserName} before you deploy again.`,
          );
        }
        return { SshPublicKeyId };
      } catch (error) {
        const known = matchError(error, transferFamily.importSshPublicKey);
        // Deploy takes over a resource that is reported as existing.
        if (known?.kind === "already exists") throw error;
        throw mapToStandardCreateError(error, { known });
      }
    },

    // SshPublicKeyBody is left out, because it can't change.
    read: async ({ ServerId, UserName, SshPublicKeyId }) => {
      const live = await describeUser(
        { ServerId, UserName },
        "TransferFamilySshPublicKey",
      );
      if (
        !live.SshPublicKeys?.some(
          (entry) => entry.SshPublicKeyId === SshPublicKeyId,
        )
      ) {
        throw new ResourceNotFoundError(
          "TransferFamilySshPublicKey was not found",
        );
      }
      return { ServerId, UserName, SshPublicKeyId };
    },

    delete: ({ ServerId, UserName, SshPublicKeyId }) =>
      remove(() =>
        transferFamilyClient().deleteSshPublicKey({
          ServerId,
          UserName,
          SshPublicKeyId,
        }),
      ),
  });

export type TransferFamilySshPublicKeyInstance = InstanceType<
  typeof TransferFamilySshPublicKey
>;
