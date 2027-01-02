import * as v from "valibot";
import { matchError } from "@notation/blueprints-core";
import {
  ResourceDeletionRefusedError,
  type ResourceOperationContext,
} from "@notation/resource";
import { change, orMissing } from "src/resources/utils/calls";
import { mapToStandardError } from "src/resources/utils/errors";
import { replaceTags, tagList, tagsOfList } from "src/resources/utils/tags";
import type { Tags } from "src/resources/utils/tags";
import { keepContext, waiting } from "src/resources/utils/wait";
import { networkFirewallClient } from "./client";

// What firewalls and rule groups have in common.

export type Context = ResourceOperationContext | undefined;

export const messageOf = (error: unknown) =>
  error instanceof Error ? error.message : String(error);

export const resourceName = v.pipe(
  v.string(),
  v.regex(
    /^[a-zA-Z0-9-]{1,128}$/,
    "Expected 1 to 128 letters, digits and hyphens",
  ),
);

export const descriptionValue = v.pipe(
  v.string(),
  v.maxLength(512),
  v.regex(/^.*$/, "Expected a single line"),
);

export const networkFirewallTags = v.pipe(
  v.record(
    v.pipe(
      v.string(),
      v.regex(
        /^(?!aws:).{1,128}$/i,
        "Expected a tag key of 1 to 128 characters that doesn't start with aws:",
      ),
    ),
    v.pipe(v.string(), v.regex(/^.{0,256}$/, "Expected up to 256 characters")),
  ),
  v.maxEntries(200, "Expected at most 200 tags"),
);

/** The key that encrypts the settings at rest. */
export const encryptionValue = v.variant("Type", [
  v.strictObject({ Type: v.literal("AWS_OWNED_KMS_KEY") }),
  v.strictObject({
    Type: v.literal("CUSTOMER_KMS"),
    /** The ARN or ID of the key, which Network Firewall must be able to use. */
    KeyId: v.pipe(v.string(), v.minLength(1), v.maxLength(2_048)),
  }),
]);
export type Encryption = v.InferOutput<typeof encryptionValue>;

/** Returns the encryption of config if AWS uses the same key. */
export function observedEncryption(
  wanted: Encryption | undefined,
  live: { Type: string; KeyId?: string } | undefined,
): Encryption | null | undefined {
  if (!wanted) return undefined;
  if (!live) return wanted.Type === "AWS_OWNED_KMS_KEY" ? wanted : null;
  const same =
    live.Type === wanted.Type &&
    (wanted.Type === "AWS_OWNED_KMS_KEY" ||
      live.KeyId === wanted.KeyId ||
      // AWS can return the ARN of a key that config names by its ID.
      Boolean(live.KeyId?.endsWith(`:key/${wanted.KeyId}`)));
  return same
    ? wanted
    : ({
        Type: live.Type,
        ...(live.Type === "CUSTOMER_KMS" && { KeyId: live.KeyId }),
      } as Encryption);
}

/** The error for a name in use. A plain one, so that deploy takes nothing over. */
export const nameTaken = (kind: string, name: string, cause?: unknown) =>
  new Error(
    `A ${kind} named ${name} already exists, and Notation can't confirm that this deployment created it. If an earlier deploy was interrupted, it may have made the ${kind}. Check it in AWS. Delete it and deploy again only if it is yours and nothing uses it.`,
    { cause },
  );

/**
 * Makes a change with the token of a read. AWS refuses it if someone else
 * changed the resource since then, and the next attempt reads it again.
 */
export async function changeWithToken<T>(
  what: string,
  context: Context,
  call: () => Promise<T>,
): Promise<T> {
  try {
    return await call();
  } catch (error) {
    const known = matchError(error);
    if (known?.code === "InvalidTokenException") {
      throw waiting(`another change of ${what} to end`, context);
    }
    throw mapToStandardError(error, { known });
  }
}

/** Makes the tags of a resource equal to `wanted`. */
export async function writeTags(
  ResourceArn: string,
  live: { Key: string; Value: string }[] | undefined,
  wanted: Tags = {},
): Promise<void> {
  const firewall = networkFirewallClient();
  await change(() =>
    replaceTags(tagsOfList(live, "Key", "Value"), wanted, {
      untag: (TagKeys) => firewall.untagResource({ ResourceArn, TagKeys }),
      tag: (tags) =>
        firewall.tagResource({
          ResourceArn,
          Tags: tagList(tags, "Key", "Value") ?? [],
        }),
    }),
  );
}

/** Deletes a resource, and waits until AWS doesn't return it any more. */
export const deleteAndWait = <Live>(
  what: string,
  context: Context,
  calls: {
    read: () => Promise<Live>;
    /** Throws or waits if the resource can't be deleted now. */
    check: (live: Live) => void;
    remove: () => Promise<unknown>;
    /** What to do when AWS refuses the delete. */
    advice: string;
  },
): Promise<void> =>
  keepContext(context, async () => {
    const live = await orMissing(calls.read());
    if (!live) return;
    if (!context?.deleting) {
      calls.check(live);
      try {
        await calls.remove();
      } catch (error) {
        const known = matchError(error);
        if (known?.kind === "not found") return;
        if (known?.kind !== "refused") {
          throw mapToStandardError(error, { known });
        }
        throw new ResourceDeletionRefusedError(
          `Network Firewall refused to delete ${what}: ${messageOf(error)} ${calls.advice}`,
          { cause: error },
        );
      }
    }
    throw waiting(`Network Firewall to delete ${what}`, context, {
      deleting: true,
    });
  });
