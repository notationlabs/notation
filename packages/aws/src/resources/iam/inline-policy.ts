import { ResourceNotFoundError } from "@notation/resource";
import type { PolicyDocument } from "src/resources/templates/iam.policy";
import { createError, readError } from "./errors";
import { decodeDocument } from "./policy-document";

/**
 * Waits for the read of an inline policy of a user or a role. Returns undefined
 * when the policy, or its user or role, doesn't exist.
 */
export async function inlineDocument(
  type: string,
  call: Promise<{ PolicyDocument: string }>,
): Promise<PolicyDocument | undefined> {
  try {
    return decodeDocument((await call).PolicyDocument);
  } catch (error) {
    const mapped = readError(type, error);
    if (ResourceNotFoundError.is(mapped)) return undefined;
    throw mapped;
  }
}

/**
 * Creates an inline policy, and fails if `owner` has one with the name. IAM has
 * no conditional write for an inline policy, so a policy that someone writes
 * between the read and the put is lost.
 */
export async function createInlinePolicy(options: {
  owner: string;
  PolicyName: string;
  read: () => Promise<PolicyDocument | undefined>;
  put: () => Promise<unknown>;
}): Promise<void> {
  const { owner, PolicyName } = options;
  if (await options.read()) {
    throw new Error(
      `The IAM ${owner} already has an inline policy named ${PolicyName}, whatever its letter case, and Notation can't confirm that this deployment created it. Choose another name. If an earlier deploy was interrupted, it may have made the policy. Delete it and deploy again only if it is yours.`,
    );
  }
  try {
    await options.put();
  } catch (error) {
    throw createError(error);
  }
}
