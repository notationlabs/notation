import { matchError } from "@notation/blueprints-core";
import {
  isPlainObject,
  ResourceNotFoundError,
  ResourceOperationPendingError,
  type ResourceOperationContext,
} from "@notation/resource";
import { readOrMissing } from "src/resources/utils/calls";
import { mapToStandardError } from "src/resources/utils/errors";
import { explainUnsetSettings } from "src/resources/utils/unset-settings";
import { keepContext } from "src/resources/utils/wait";
import { waitingLong } from "src/resources/utils/wait-long";
import { beingDeleted, takeoverRefusal } from "./shared";

type Context = ResourceOperationContext | undefined;

/** How far AWS Config is with the last change in all accounts. */
export type DeploymentStatus = {
  state?: string;
  errorCode?: string;
  errorMessage?: string;
  changedAt?: Date;
};

/** An account in which the last change has failed. */
export type FailedAccount = {
  AccountId?: string;
  ErrorCode?: string;
  ErrorMessage?: string;
};

/** A change can take a moment to show in the status. */
const STALE_READS = 5;

/**
 * Follows the changes of a kind of resource that AWS Config deploys to the
 * accounts of an organization. Its calls return before the accounts are done.
 */
export function organizationDeployments({
  type,
  what,
  exists,
  readStatus,
  failedAccounts,
}: {
  /** The name of the class. */
  type: string;
  /** What messages call it, such as `organization rule`. */
  what: string;
  exists: (name: string) => Promise<boolean>;
  /** Returns undefined if AWS Config has no status. */
  readStatus: (name: string) => Promise<DeploymentStatus | undefined>;
  failedAccounts: (name: string, state: string) => Promise<FailedAccount[]>;
}) {
  /** What this process created and whose result no read has seen yet. */
  const created = new Set<string>();

  const failure = async (name: string, status: DeploymentStatus) => {
    // The accounts only add to the message, so their read can fail.
    const accounts = await failedAccounts(name, status.state ?? "").catch(
      () => [],
    );
    const reasons = [
      reasonOf(status.errorCode, status.errorMessage),
      ...accounts
        .slice(0, 5)
        .map(
          (account) =>
            `Account ${account.AccountId}: ${reasonOf(account.ErrorCode, account.ErrorMessage) || "no reason"}`,
        ),
    ].filter(Boolean);
    return new Error(
      `AWS Config reports ${status.state} for the ${what} ${name}. ${reasons.join(" ") || "It gave no reason."} Fix the cause, then deploy again.`,
    );
  };

  return {
    /** Throws if the name is taken. */
    async checkFree(name: string): Promise<void> {
      if (!(await exists(name))) return;
      const state = (await readStatus(name))?.state;
      if (state === "DELETE_SUCCESSFUL") return;
      throw state === "DELETE_IN_PROGRESS"
        ? beingDeleted(what, name)
        : takeoverRefusal(type, name);
    },

    /** Lets the next read wait for the new resource. */
    wasCreated: (name: string) => void created.add(name),

    /**
     * Waits in a read until no change is in progress. Returns whether the last
     * one failed. Throws if that was the create. Deploy has recorded the
     * resource by then, so the next deploy can repair it.
     */
    async settle(name: string, context: Context): Promise<boolean> {
      const status = await readStatus(name);
      const isNew = created.has(name);
      const isStale = !status || isState(status, "DELETE_");
      if (
        isState(status, "_IN_PROGRESS") ||
        (isNew && isStale && Number(context?.waits ?? 0) < STALE_READS)
      ) {
        throw waitingLong(
          `AWS Config to deploy the ${what} ${name} to all accounts`,
          context,
        );
      }
      created.delete(name);
      if (status?.state === "DELETE_SUCCESSFUL") {
        throw new ResourceNotFoundError(`${type} was not found`);
      }
      const failed = isState(status, "_FAILED");
      if (failed && isNew) throw await failure(name, status!);
      return failed;
    },

    /**
     * Sends an update once, and then waits until all accounts have it. Throws
     * to wait, so that the operation runs again with the context. `prepare`
     * returns the call, and the settings in it that the config lacks.
     */
    async update(
      name: string,
      context: Context,
      prepare: () => Promise<{
        send: () => Promise<unknown>;
        sentBack: object;
      }>,
    ): Promise<void> {
      const reason = `AWS Config to update the ${what} ${name} in all accounts`;
      if (!context?.sent) {
        const { send, sentBack } = await prepare();
        const before = timeOf(await readStatus(name));
        try {
          await send();
        } catch (error) {
          throw (
            busy(error, what, name) ??
            explainUnsetSettings(mapToStandardError(error), sentBack)
          );
        }
        throw waitingLong(reason, context, {
          sent: true,
          ...(before && { before }),
        });
      }
      const status = await readStatus(name);
      if (isStale(status, context) || isState(status, "_IN_PROGRESS")) {
        throw waitingLong(reason, context, countCheck(context));
      }
      if (isState(status, "_FAILED")) throw await failure(name, status!);
    },

    /** Sends a delete once, and then waits until all accounts are done. */
    delete: (
      name: string,
      context: Context,
      send: () => Promise<unknown>,
    ): Promise<void> =>
      keepContext(context, async () => {
        if (!(await exists(name))) return;
        const status = await readStatus(name);
        if (status?.state === "DELETE_SUCCESSFUL") return;
        const reason = `AWS Config to delete the ${what} ${name} in all accounts`;
        if (!context?.deleting) {
          if (status?.state !== "DELETE_IN_PROGRESS") {
            try {
              await send();
            } catch (error) {
              if (matchError(error)?.kind === "not found") return;
              throw busy(error, what, name) ?? mapToStandardError(error);
            }
          }
          const before = timeOf(status);
          throw waitingLong(reason, context, {
            deleting: true,
            ...(before && { before }),
          });
        }
        // An earlier delete can have failed too.
        if (status?.state === "DELETE_FAILED" && !isStale(status, context)) {
          throw await failure(name, status);
        }
        throw waitingLong(reason, context, countCheck(context));
      }),
  };
}

/** Goes through the pages of a list, and returns the entry that matches. */
export async function findInPages<T>(
  type: string,
  page: (
    NextToken: string | undefined,
  ) => Promise<{ entries: T[] | undefined; next: string | undefined }>,
  matches: (entry: T) => boolean,
): Promise<T> {
  const tokens = new Set<string>();
  let token: string | undefined;
  do {
    const { entries, next } = await readOrMissing(type, () => page(token));
    const found = entries?.find(matches);
    if (found) return found;
    token = next || undefined;
    if (token && tokens.has(token)) {
      throw new Error("AWS Config returned the same page again");
    }
    if (token) tokens.add(token);
  } while (token);
  throw new ResourceNotFoundError(`${type} was not found`);
}

/**
 * Returns the settings that an update sends although the config lacks them,
 * also those inside an object.
 */
export function sentBack(
  sent: Record<string, any>,
  params: Record<string, any>,
): object {
  return Object.fromEntries(
    Object.entries(sent).flatMap(([name, value]): [string, unknown][] => {
      if (value === undefined) return [];
      const wanted = params[name];
      if (wanted === undefined) return [[name, value]];
      if (!isPlainObject(value) || !isPlainObject(wanted)) return [];
      return Object.entries(sentBack(value, wanted));
    }),
  );
}

const isState = (status: DeploymentStatus | undefined, part: string) =>
  status?.state?.includes(part) ?? false;

const timeOf = (status: DeploymentStatus | undefined) =>
  status?.changedAt?.toISOString();

const isStale = (
  status: DeploymentStatus | undefined,
  context: ResourceOperationContext,
) =>
  Number(context.checks ?? 0) < STALE_READS &&
  (!status || timeOf(status) === context.before);

const countCheck = (context: ResourceOperationContext) => ({
  checks: Number(context.checks ?? 0) + 1,
});

const reasonOf = (code: string | undefined, message: string | undefined) =>
  [code, message].filter(Boolean).join(": ");

/** AWS Config refuses a change while it still works on an earlier one. */
const busy = (error: unknown, what: string, name: string) =>
  matchError(error)?.code === "ResourceInUseException"
    ? new ResourceOperationPendingError(
        `Waiting for an earlier change of the ${what} ${name}: ${(error as Error).message}`,
        { retryAfterMs: 15_000, cause: error },
      )
    : undefined;
