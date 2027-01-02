import * as v from "valibot";
import { ResourceCreationUnknownError } from "@notation/resource";
import { change } from "src/resources/utils/calls";
import { createError } from "./errors";

/** The parts that an IAM user's SSH keys and signing certificates share. */
export type CredentialStatus = "Active" | "Inactive";

type Names = {
  /** What the credential is, such as `SSH public key`. */
  noun: string;
  UserName: string;
};

/** The name of an IAM user, up to the `longest` that the credential accepts. */
export const userNameValue = (longest: number) =>
  v.pipe(
    v.string(),
    v.regex(
      new RegExp(`^[\\w+=,.@-]{1,${longest}}$`),
      `Expected 1 to ${longest} letters, digits and _ + = , . @ -`,
    ),
  );

/**
 * A public key or a certificate. Refuses a private key, because the state holds
 * the value as plain text.
 */
export const publicPartValue = v.pipe(
  v.string(),
  v.regex(
    /^[\t\n\r\x20-\u00FF]{1,16384}$/,
    "Expected 1 to 16,384 Latin characters",
  ),
  v.check(
    (text) => !/PRIVATE KEY/i.test(text),
    "This contains a private key. Keep that one secret, and use only the public part",
  ),
);

export const statusValue = v.picklist(["Active", "Inactive"]);

/**
 * Uploads a credential. IAM makes each one active, so this refuses an inactive
 * one. That also keeps deploy from uploading an active copy of an inactive
 * credential that someone deleted.
 */
export async function upload<T>(
  { noun, UserName }: Names,
  Status: CredentialStatus | undefined,
  call: () => Promise<T>,
): Promise<T> {
  if (Status === "Inactive") {
    throw new Error(
      `IAM can't create an inactive ${noun} for ${UserName}. If it was deleted outside Notation, remove it from your code.`,
    );
  }
  try {
    return await call();
  } catch (error) {
    const mapped = createError(error);
    if (!ResourceCreationUnknownError.is(mapped)) throw mapped;
    throw new ResourceCreationUnknownError(
      `${mapped.message.replace(/\.$/, "")}. IAM may have added the ${noun} to the user ${UserName}. If the next deploy says that it is a duplicate, delete it in IAM and deploy again.`,
      { cause: mapped },
    );
  }
}

/** Changes the status, unless the config doesn't set it or it has expired. */
export async function setStatus(
  { noun, UserName }: Names,
  Status: CredentialStatus | undefined,
  readStatus: () => Promise<string | undefined>,
  call: (Status: CredentialStatus) => Promise<unknown>,
): Promise<void> {
  if (!Status) return;
  if ((await readStatus()) === "Expired") {
    throw new Error(
      `IAM reports the ${noun} of ${UserName} as Expired, and Notation doesn't change the status of such a one. Declare another with a new ID, use that one, and then remove this one.`,
    );
  }
  await change(() => call(Status));
}
