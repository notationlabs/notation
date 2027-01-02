import { randomUUID } from "node:crypto";
import * as v from "valibot";
import type { GetOperationOutput } from "@notation/blueprints-aws-servicediscovery";
import {
  ResourceCreationUnknownError,
  ResourceNotFoundError,
  type ResourceOperationContext,
} from "@notation/resource";
import { cloudMapClient } from "src/resources/servicediscovery/client";
import { callsByCode } from "src/resources/utils/calls-by-code";
import { mapToCreatedError } from "src/resources/utils/errors";
import { replaceTags, tagList, tagsOfList } from "src/resources/utils/tags";
import { keepContext, waiting } from "src/resources/utils/wait";

type Context = ResourceOperationContext | undefined;

// AWS's API model gives these errors the status 404 or 409, but its API
// reference gives them 400.
const calls = callsByCode({
  InstanceNotFound: "not found",
  NamespaceNotFound: "not found",
  OperationNotFound: "not found",
  ResourceNotFoundException: "not found",
  ServiceNotFound: "not found",
  ResourceInUse: "refused",
  // The same change is still being made, such as by an interrupted deploy.
  DuplicateRequest: "retry",
});

// One by one, because bundling the types can fail on a destructured export.
export const change = calls.change;
export const read = calls.read;
export const remove = calls.remove;

export const descriptionValue = v.pipe(v.string(), v.maxLength(1024));

export const ttlValue = v.pipe(
  v.number(),
  v.integer(),
  v.minValue(0),
  v.maxValue(2147483647),
);

/**
 * The ID of a namespace or service. Cloud Map also takes an ARN, which it needs
 * for a namespace that another account shares. A read by ID can't find anything
 * there, and deploy would take a resource for missing.
 */
export const ownId = (what: string) =>
  v.pipe(
    v.string(),
    v.regex(/^(?!arn:)/, `Expected the ID of the ${what}, not its ARN`),
  );

/**
 * Makes a call that configures a new resource. Cloud Map can take a moment to
 * find it, so a missing one is final only after a while.
 */
export async function whileNew(
  context: Context,
  call: () => Promise<unknown>,
): Promise<void> {
  try {
    await read("The new resource", call);
  } catch (error) {
    if (!ResourceNotFoundError.is(error)) throw error;
    throw Number(context?.waits ?? 0) < 5
      ? waiting("Cloud Map to find the new resource", context)
      : error.cause;
  }
}

/**
 * Whether the answer to an earlier request of this create was lost, so that the
 * resource can already exist. A token alone doesn't say that: deploy also keeps
 * it after a request that Cloud Map refused for now.
 */
export const isAnswerLost = (context: Context): boolean =>
  context?.lost === true;

/** How often a create sends the same request again when its answer is lost. */
const RESENDS = 5;

/**
 * Makes the call that creates something. Cloud Map makes only one resource for
 * the requests with the same token, so this sends a request again if its answer
 * is lost. `taken` is the message if the resource exists.
 */
export async function create<T>(
  context: Context,
  call: (CreatorRequestId: string) => Promise<T>,
  taken: string,
): Promise<T> {
  const token =
    typeof context?.token === "string" ? context.token : randomUUID();
  try {
    // Also after an error that deploy retries, such as a rate limit.
    return await keepContext({ ...context, token }, () =>
      calls.create(() => call(token), taken),
    );
  } catch (error) {
    if (
      ResourceCreationUnknownError.is(error) &&
      Number(context?.waits ?? 0) < RESENDS
    ) {
      throw waiting("an answer of Cloud Map", context, { token, lost: true });
    }
    throw error;
  }
}

type Operation = GetOperationOutput["Operation"];

/** The operation that an earlier attempt started. */
const startedId = (context: Context) =>
  typeof context?.operationId === "string" ? context.operationId : undefined;

/** Whether an earlier attempt has started the operation of this change. */
export const isStarted = (context: Context): boolean =>
  startedId(context) !== undefined;

function needOperationId(answer: { OperationId?: string }): string {
  if (!answer.OperationId) {
    throw new Error(
      "Cloud Map returned no OperationId, so deploy can't tell whether it made the change. Check the resource in Cloud Map before you deploy again.",
    );
  }
  return answer.OperationId;
}

/** Returns the operation if it has succeeded. Waits while it runs. */
function settled(
  what: string,
  operation: Operation | undefined,
  context: Context,
): Operation {
  if (operation?.Status === "SUCCESS") return operation;
  if (operation?.Status === "FAIL") {
    const { ErrorCode, ErrorMessage } = operation;
    throw new Error(
      `Cloud Map couldn't finish ${what}: ${[ErrorCode, ErrorMessage].filter(Boolean).join(": ") || "it gave no reason"}`,
    );
  }
  throw waiting(`Cloud Map to finish ${what}`, context);
}

/** Reads an operation. It can take a moment until Cloud Map finds a new one. */
async function getOperation(
  OperationId: string,
): Promise<Operation | undefined> {
  try {
    const { Operation } = await read("The operation", () =>
      cloudMapClient().getOperation({ OperationId }),
    );
    return Operation;
  } catch (error) {
    if (ResourceNotFoundError.is(error)) return undefined;
    throw error;
  }
}

/**
 * Creates something with a call that returns an operation, and waits for the
 * operation. Returns the operation, which has the ID of the new resource.
 */
export async function createWithOperation(
  what: string,
  context: Context,
  start: (CreatorRequestId: string) => Promise<{ OperationId?: string }>,
  taken: string,
): Promise<Operation> {
  const operationId =
    startedId(context) ?? (await startCreate(context, start, taken));
  const started = { ...context, operationId };
  const operation = await calls.createStatus(
    `Cloud Map to finish ${what}`,
    started,
    () => getOperation(operationId),
  );
  return settled(what, operation, started);
}

async function startCreate(
  context: Context,
  start: (CreatorRequestId: string) => Promise<{ OperationId?: string }>,
  taken: string,
): Promise<string> {
  const answer = await create(context, start, taken);
  try {
    return needOperationId(answer);
  } catch (error) {
    throw mapToCreatedError(error);
  }
}

/**
 * Makes a change or a delete with a call that returns an operation, and waits
 * for the operation. `start` returns undefined if there is nothing to do.
 */
export const changeWithOperation = (
  what: string,
  context: Context,
  start: () => Promise<{ OperationId?: string } | undefined>,
): Promise<void> =>
  keepContext(context, async () => {
    let operationId = startedId(context);
    if (!operationId) {
      const answer = await start();
      if (!answer) return;
      operationId = needOperationId(answer);
    }
    const started = { ...context, operationId };
    await keepContext(started, async () => {
      const operation = await change(() => getOperation(started.operationId));
      settled(what, operation, started);
    });
  });

/** Returns the ID in the result of an operation that made a namespace. */
export function newNamespaceId({ Targets }: Operation): string {
  const id = Targets?.NAMESPACE;
  if (!id) {
    throw mapToCreatedError(
      new Error(
        "Cloud Map didn't return the ID of the new namespace. Find the namespace in your account before you deploy again.",
      ),
    );
  }
  return id;
}

export const readTags = async (ResourceARN: string) => {
  const { Tags } = await change(() =>
    cloudMapClient().listTagsForResource({ ResourceARN }),
  );
  return tagsOfList(Tags, "Key", "Value");
};

export async function setTags(
  ResourceARN: string,
  wanted: Record<string, string> = {},
): Promise<void> {
  const client = cloudMapClient();
  const current = await readTags(ResourceARN);
  await change(() =>
    replaceTags(current, wanted, {
      untag: (TagKeys) => client.untagResource({ ResourceARN, TagKeys }),
      tag: (tags) =>
        client.tagResource({
          ResourceARN,
          Tags: tagList(tags, "Key", "Value") ?? [],
        }),
    }),
  );
}
