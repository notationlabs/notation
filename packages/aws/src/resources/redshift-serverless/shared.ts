import * as v from "valibot";
import {
  ResourceDeletionRefusedError,
  type ResourceOperationContext,
} from "@notation/resource";
import { matchError } from "@notation/blueprints-core";
import {
  assertApplied,
  notApplied,
} from "src/resources/utils/database/database";
import { mapToStandardError } from "src/resources/utils/errors";
import { removedMember } from "src/resources/utils/removed-member";
import {
  replaceTags,
  tagList,
  tagsOfList,
  type Tags,
} from "src/resources/utils/tags";
import { checkState, waiting } from "src/resources/utils/wait";
import { redshiftServerlessClient } from "./client";

// What RedshiftServerlessNamespace and RedshiftServerlessWorkgroup share.

type Params = Record<string, unknown>;

/** How often deploy waits for another operation, for about 15 minutes. */
const MAX_WAITS = 20;

export const serverlessName = v.pipe(
  v.string(),
  v.regex(
    /^[a-z0-9-]{3,64}$/,
    "Expected 3 to 64 lowercase letters, digits and hyphens",
  ),
);

/** Throws the error that makes deploy wait while AWS makes a change. */
export const settled = (
  subject: string,
  status: string | undefined,
  context: ResourceOperationContext | undefined,
): void =>
  checkState(
    subject,
    status,
    { changing: ["CREATING", "MODIFYING", "DELETING"], failed: [] },
    context,
  );

/** The plain error for a taken name. Deploy would take over a typed one. */
export const nameTaken = (subject: string) =>
  new Error(
    `The ${subject} already exists, and Notation can't confirm that this deployment created it. If an earlier deploy was interrupted, it may have made it. Check it in Redshift, and check its data before you delete anything. Or choose another name.`,
  );

/**
 * Returns the error to throw for a failed change. Redshift refuses a change
 * while another operation runs, so deploy then waits. The blueprint doesn't
 * record a message for a conflict, so every other one stops deploy.
 */
export function changeError(
  error: unknown,
  subject: string,
  context: ResourceOperationContext | undefined,
): unknown {
  const known = matchError(error);
  const waits = typeof context?.waits === "number" ? context.waits : 0;
  if (isBusy(error) && waits < MAX_WAITS) {
    return waiting(`the operation that runs on the ${subject}`, context);
  }
  return mapToStandardError(error, { known });
}

const isBusy = (error: unknown) =>
  matchError(error)?.kind === "refused" &&
  /operation (is )?running/i.test((error as Error).message);

/**
 * Throws if someone created another resource with the name. `Refusal` is the
 * error to throw.
 */
export function assertOurs(
  subject: string,
  live: string,
  recorded: string | undefined,
  Refusal: new (message: string) => Error = Error,
): void {
  if (recorded === undefined || recorded === live) return;
  throw new Refusal(
    `The ${subject} isn't the one that Notation created, because its ID is ${live} and not ${recorded}. Nothing was changed. If nobody needs it, delete it in Redshift.`,
  );
}

/** One update request. It changes `params`, which AWS takes together. */
export type Change = { params: string[]; send: () => Promise<unknown> };

/**
 * Makes one of `changes` in each attempt, in their order, because Redshift
 * Serverless takes one setting per request. Each change must show in `read`
 * before the next one. Returns once all of them do.
 *
 * `read` has the live values in the form of `wanted`. A param that it lacks,
 * such as a password, counts as changed after its request.
 */
export async function sendInTurn(
  subject: string,
  changes: Change[],
  wanted: object,
  read: object,
  context: ResourceOperationContext | undefined,
): Promise<void> {
  const sent = Array.isArray(context?.sent) ? (context.sent as string[]) : [];
  assertApplied(subject, notApplied(sent, wanted, read), context);
  const next = changes.find(
    ({ params }) => !params.some((name) => sent.includes(name)),
  );
  if (!next) return;
  try {
    await next.send();
  } catch (error) {
    throw changeError(error, subject, context);
  }
  throw waiting(
    `the change of ${next.params.join(", ")}`,
    { ...context, waits: 0 },
    { sent: [...sent, ...next.params], settledReads: 0 },
  );
}

/**
 * Sends a delete, and throws the error that makes deploy wait until the
 * resource is gone. `refused` says what else can block the delete.
 */
export async function sendDelete(
  subject: string,
  context: ResourceOperationContext | undefined,
  send: () => Promise<unknown>,
  refused: string,
): Promise<void> {
  try {
    await send();
  } catch (error) {
    const known = matchError(error);
    if (known?.kind === "not found") return;
    if (known?.kind === "refused" && !isBusy(error)) {
      throw new ResourceDeletionRefusedError(
        `${(error as Error).message} Redshift deleted nothing. ${refused}`,
        { cause: error },
      );
    }
    throw changeError(error, subject, context);
  }
  throw waiting(`Redshift to delete the ${subject}`, context, {
    deleting: true,
  });
}

/**
 * Refuses to stop setting a param or a member of it, because AWS doesn't say
 * what an update then does. `resets` has the params that config can drop.
 */
export function rejectRemoval(
  previous: object,
  desired: object,
  resets: readonly string[],
  hints: Record<string, string> = {},
): string | undefined {
  for (const [name, value] of Object.entries(previous)) {
    if (resets.includes(name)) continue;
    const path = removedMember(value, (desired as Params)[name], name);
    if (path === undefined) continue;
    return `Redshift would keep the value of ${path}, because AWS doesn't say how to return it to its default. ${hints[name] ?? "Set it to another value instead."}`;
  }
  return undefined;
}

export async function readTags(resourceArn: string): Promise<Tags> {
  try {
    const { tags } = await redshiftServerlessClient().listTagsForResource({
      resourceArn,
    });
    return tagsOfList(tags, "key", "value");
  } catch (error) {
    throw mapToStandardError(error);
  }
}

/** Makes the tags of the resource with this ARN equal to `wanted`. */
export async function writeTags(
  resourceArn: string,
  wanted: Tags,
): Promise<void> {
  const redshift = redshiftServerlessClient();
  const current = await readTags(resourceArn);
  try {
    await replaceTags(current, wanted, {
      untag: (tagKeys) => redshift.untagResource({ resourceArn, tagKeys }),
      tag: (tags) =>
        redshift.tagResource({
          resourceArn,
          tags: tagList(tags, "key", "value") ?? [],
        }),
    });
  } catch (error) {
    throw mapToStandardError(error);
  }
}
