import { matchError } from "@notation/blueprints-core";
import type { ResourceOperationContext } from "@notation/resource";
import {
  awsCallMayHaveTakenEffect,
  mapToStandardCreateError,
} from "src/resources/utils/errors";
import { waiting } from "src/resources/utils/wait";

// What the hand-written resources of AppSync share.

export type Context = ResourceOperationContext | undefined;

/** How often a create sends a call again after a lost answer. */
const RESENDS = 5;

/**
 * Makes a call of a create that can be made again, because it sets something
 * that the API or the domain always has. The create must check first that
 * nobody has set it. After a lost answer, the next attempt gets `free` in its
 * context, which says that this check has passed.
 */
export async function sendCreate(
  what: string,
  context: Context,
  send: () => Promise<unknown>,
): Promise<void> {
  try {
    await send();
  } catch (error) {
    if (
      awsCallMayHaveTakenEffect(error) &&
      Number(context?.waits ?? 0) < RESENDS
    ) {
      throw waiting(`AppSync to answer for ${what}`, context, { free: true });
    }
    throw mapToStandardCreateError(error, { known: matchError(error) });
  }
}

/**
 * Makes the first attempt to read a new resource wait, because the answer could
 * still be that from before the create.
 */
export function waitAtFirst(what: string, context: ResourceOperationContext) {
  if (context.tries === 1) throw waiting(what, context);
}

/** The text of AppSync about a failure, as the end of an error message. */
export const detailsOf = (details: string | null | undefined) =>
  details ? `: ${details.replace(/[^.]$/, "$&.")}` : ".";
