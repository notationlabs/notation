import { matchError } from "@notation/blueprints-core";
import {
  ResourceNotFoundError,
  ResourceOperationPendingError,
  type RejectChange,
  type ResourceOperationContext,
} from "@notation/resource";
import { canAppear, createError } from "src/resources/ec2/shared";
import { mapToStandardError } from "src/resources/utils/errors";
import { removedMember } from "src/resources/utils/removed-member";
import { keepContext, waiting } from "src/resources/utils/wait";

type Context = ResourceOperationContext | undefined;

/** A call that changes one thing, and the name of that thing. */
export type Step = { name: string; send: () => Promise<unknown> };

/**
 * Makes the changes that a resource still needs. `read` returns the resource,
 * and throws a pending error while EC2 changes it. `next` returns the first
 * change that is missing. Deploy makes one change, waits until `read` shows it,
 * and then goes on, so an interrupted update can't make a change twice.
 */
export function makeChanges<T>(
  id: string,
  context: Context,
  read: (context: Context) => Promise<T>,
  next: (live: T) => Step | undefined,
): Promise<T> {
  return keepContext(context, async () => {
    const live = await read(context);
    const step = next(live);
    if (!step) return live;
    const sent = sentSteps(context);
    if (sent.includes(step.name)) {
      throw waiting(`EC2 to show the new ${step.name} of ${id}`, context);
    }
    try {
      await step.send();
    } catch (error) {
      throw mapToStandardError(error);
    }
    throw waiting(
      `EC2 to change ${id}`,
      { ...context, waits: 0 },
      { sent: [...sent, step.name] },
    );
  });
}

const sentSteps = (context: Context): string[] =>
  Array.isArray(context?.sent) ? context.sent.map(String) : [];

/**
 * Deletes a resource, and waits until `read` no longer finds it. Succeeds when
 * it is already gone, also if the blueprint doesn't know the error for that.
 */
export async function deleteAndWait(
  id: string,
  context: Context,
  calls: {
    send: () => Promise<unknown>;
    read: (context: Context) => Promise<unknown>;
  },
): Promise<void> {
  const isGone = async (at: Context) =>
    (await ifFound(calls.read(at).then(() => true))) === undefined;
  if (!context?.deleting) {
    try {
      await calls.send();
    } catch (error) {
      const known = matchError(error);
      if (known?.kind === "not found") return;
      if (!known && (await isGone(context).catch(() => false))) return;
      throw mapToStandardError(error, { known });
    }
  }
  const sent = { ...context, deleting: true };
  await keepContext(sent, async () => {
    if (await isGone(sent)) return;
    throw waiting(`EC2 to delete ${id}`, sent);
  });
}

/**
 * Checks a state such as `modify-in-progress`. A failed change doesn't stop a
 * read, because the next update can make the change again. It only fails the
 * operation that made the change.
 */
export function checkProgress(
  id: string,
  { State, StateMessage }: { State?: string; StateMessage?: string },
  context: Context,
): void {
  if (State?.endsWith("-in-progress")) {
    throw waiting(`${id}, which is ${State}`, context);
  }
  const failed =
    State === "create-failed" ||
    (State === "delete-failed" && context?.deleting) ||
    (State === "modify-failed" && sentSteps(context).length > 0);
  if (failed) {
    throw new Error(
      `EC2 reports the state ${State} for ${id}${StateMessage ? `: ${StateMessage}` : ""}. Correct the cause before you deploy again.`,
    );
  }
}

/**
 * Makes a read before a create. An error then never means that the create might
 * have made something. Waits for a resource that EC2 can't find yet.
 */
export async function readFirst<T>(
  context: Context,
  read: () => Promise<T>,
): Promise<T> {
  try {
    return await read();
  } catch (error) {
    if (ResourceOperationPendingError.is(error)) throw error;
    if (!canAppear(error, context)) throw mapToStandardError(error);
    throw waiting("EC2 to find a resource that this one needs", context);
  }
}

/** Returns undefined in place of a resource that a read can't find. */
export async function ifFound<T>(read: Promise<T>): Promise<T | undefined> {
  try {
    return await read;
  } catch (error) {
    if (ResourceNotFoundError.is(error)) return undefined;
    throw error;
  }
}

const turns = new Map<string, Promise<unknown>>();

/** Runs the calls with the same name one after the other. */
function inTurn<T>(name: string, run: () => Promise<T>): Promise<T> {
  const turn = (turns.get(name) ?? Promise.resolve()).then(run, run);
  turns.set(name, turn);
  return turn;
}

/**
 * Makes a create that can return an existing resource for a request that is
 * the same as an earlier one. Refuses an ID that `existing` returned before
 * the create, because a destroy would then delete someone else's resource.
 */
export function createNew<T>(
  name: string,
  context: Context,
  calls: {
    existing: () => Promise<string[]>;
    create: () => Promise<T>;
    idOf: (created: T) => string | undefined;
  },
): Promise<string> {
  return inTurn(name, async () => {
    const before = await readFirst(context, calls.existing);
    let id: string | undefined;
    try {
      id = calls.idOf(await calls.create());
    } catch (error) {
      throw createError(error, context);
    }
    if (!id) {
      throw new Error(
        `EC2 returned no ID for the ${name}. Look for it in EC2 before you deploy again.`,
      );
    }
    if (before.includes(id)) {
      throw new Error(
        `EC2 already has a ${name} with these settings, ${id}, and doesn't make a second one. Notation can't confirm that this deployment created it, and doesn't take it over. If an interrupted deploy made it, delete it in EC2 and deploy again.`,
      );
    }
    return id;
  });
}

/** Refuses to remove a setting that AWS has no documented way to reset. */
export const refuseRemoval =
  <P extends object>(...names: (keyof P & string)[]): RejectChange<P> =>
  (previous, desired, { replace }) => {
    if (replace || !desired) return undefined;
    const set = Object.fromEntries(
      names.map((name) => [name, previous[name]] as const),
    );
    const removed = removedMember(set, desired);
    return (
      removed &&
      `AWS doesn't document how to reset ${removed}. Set it to the value that you want instead of removing it.`
    );
  };

/** Refuses every change that would replace the resource. */
export const refuseReplace =
  <P extends object>(message: string): RejectChange<P> =>
  (_previous, _desired, { replace }) =>
    replace ? message : undefined;

/** What to add to and to remove from a live list to get the wanted one. */
export function listChanges<T>(
  live: readonly T[],
  wanted: readonly T[],
  keyOf: (entry: T) => string = String,
): { added: T[]; removed: T[] } {
  const keys = (list: readonly T[]) => new Set(list.map(keyOf));
  const [has, wants] = [keys(live), keys(wanted)];
  return {
    added: wanted.filter((entry) => !has.has(keyOf(entry))),
    removed: live.filter((entry) => !wants.has(keyOf(entry))),
  };
}

/** The list for a request, or undefined if it is empty. */
export const some = <T>(list: T[]): T[] | undefined =>
  list.length > 0 ? list : undefined;
