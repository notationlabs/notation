import { callsByCode } from "src/resources/utils/calls-by-code";

/**
 * Makes the calls of SES. An account can make one call of a kind per second,
 * and SES can name that error in another way than the blueprint does.
 */
export const sesCalls = callsByCode({
  Throttling: "retry",
  ThrottlingException: "retry",
});

/** The message for a resource that exists before deploy creates it. */
export const takenMessage = (what: string, place: string) =>
  `${what} already exists ${place}, and Notation can't confirm that this deployment created it. If you changed the ID of the resource in your code, change it back. Otherwise, choose another name. If an earlier deploy was interrupted, it may have created it. Delete it in SES and deploy again only if nothing else uses it.`;
