import { Buffer } from "node:buffer";
import * as v from "valibot";
import { isCredentialMarker, isUnknownAfterApply } from "@notation/resource";

const userDataValue = v.pipe(
  v.string(),
  v.minLength(1),
  v.maxBytes(16_384, "Expected at most 16 KB of user data"),
);

/**
 * The script or cloud-init config that an instance runs when it first starts,
 * as plain text. Deploy encodes it. Plans hide it. Pass it from a credential
 * source if it holds a secret, because state stores a value that is written in
 * the config.
 */
export const userDataParam = {
  propertyType: "param",
  presence: "optional",
  sensitive: true,
  value: userDataValue,
} as const;

/** User data that deploy removes when the config leaves it out. */
export const clearableUserDataParam = {
  ...userDataParam,
  value: v.nullable(userDataValue),
  default: null,
} as const;

export const encodeUserData = (text: string) =>
  Buffer.from(text, "utf8").toString("base64");

/**
 * Returns what a read says about the user data, without the text that EC2
 * returned. A read goes into plans and logs, and someone can have put a secret
 * in the user data outside deploy.
 */
export function readUserData(
  encoded: string | undefined,
  wanted: unknown,
): { UserData?: string | null } {
  // Deploy doesn't hold the value of a credential when it reads.
  if (isCredentialMarker(wanted) || isUnknownAfterApply(wanted)) return {};
  if (!encoded) return { UserData: null };
  if (typeof wanted === "string" && encodeUserData(wanted) === encoded) {
    return { UserData: wanted };
  }
  return { UserData: "(other user data than in the config)" };
}
