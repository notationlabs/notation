import * as v from "valibot";
import {
  ResourceOperationPendingError,
  type ResourceOperationContext,
} from "@notation/resource";
import { matchError } from "@notation/blueprints-core";
import {
  mapToStandardCreateError,
  mapToStandardError,
} from "src/resources/utils/errors";
import { waiting } from "src/resources/utils/wait";

/** The ID and not the ARN, so that a file system has only one key. */
export const fileSystemId = v.pipe(
  v.string(),
  v.regex(
    /^fs-[0-9a-f]{8,40}$/,
    "Expected the ID of a file system, such as fs-0123456789abcdef0",
  ),
);

/** The message for a move of a setting to another file system. */
export const otherFileSystem = (setting: string) => () =>
  `Deploy can't move ${setting} to another file system. Set FileSystemId back, or declare another resource with its own ID for the other file system.`;

/** How often deploy sends a change again that EFS refuses as busy. */
const BUSY_RETRIES = 10;

/** Another change of the file system, such as of its throughput, still runs. */
const isBusy = (error: unknown) =>
  matchError(error)?.code === "IncorrectFileSystemLifeCycleState";

/** Sends a create. Waits without a context, because nothing was made yet. */
export async function sendCreate(
  FileSystemId: string,
  send: () => Promise<unknown>,
): Promise<void> {
  try {
    await send();
  } catch (error) {
    if (isBusy(error)) {
      throw new ResourceOperationPendingError(
        `Waiting for the file system ${FileSystemId} to accept a change`,
        { retryAfterMs: 10_000, cause: error },
      );
    }
    throw mapToStandardCreateError(error);
  }
}

/** Sends an update or a delete. */
export async function sendChange(
  FileSystemId: string,
  context: ResourceOperationContext | undefined,
  send: () => Promise<unknown>,
): Promise<void> {
  try {
    await send();
  } catch (error) {
    const refusals = Number(context?.refusals ?? 0);
    if (isBusy(error) && refusals < BUSY_RETRIES) {
      throw waiting(
        `the file system ${FileSystemId} to accept a change`,
        context,
        { refusals: refusals + 1 },
      );
    }
    throw mapToStandardError(error);
  }
}

/** Sends a delete, which has nothing to do if the file system is gone. */
export const sendDelete = (
  FileSystemId: string,
  context: ResourceOperationContext | undefined,
  send: () => Promise<unknown>,
): Promise<void> =>
  sendChange(FileSystemId, context, async () => {
    try {
      await send();
    } catch (error) {
      if (matchError(error)?.kind !== "not found") throw error;
    }
  });
