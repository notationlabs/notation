import { randomUUID } from "node:crypto";
import * as v from "valibot";
import { errorMetadata, matchError } from "@notation/blueprints-core";
import {
  ResourceCreationUnknownError,
  ResourceNotFoundError,
  ResourceOperationPendingError,
  type RejectChangeContext,
  type ResourceOperationContext,
} from "@notation/resource";
import { ec2Client } from "src/resources/ec2/client";
import {
  awsCallMayHaveTakenEffect,
  mapToStandardCreateError,
  mapToStandardError,
} from "src/resources/utils/errors";
import { replaceTags, tagList, type Tags } from "src/resources/utils/tags";
import { keepContext, waiting } from "src/resources/utils/wait";

export const tagsValue = v.pipe(
  v.record(
    v.pipe(
      v.string(),
      v.regex(
        /^(?!aws:)./is,
        "Expected a tag key that isn't empty and doesn't start with aws:",
      ),
    ),
    v.string(),
  ),
  v.maxEntries(50, "Expected at most 50 tags"),
);

/** Makes a read. Throws the error for a missing resource if EC2 can't find it. */
export async function readOrMissing<T>(
  name: string,
  call: () => Promise<T>,
): Promise<T> {
  try {
    return await call();
  } catch (error) {
    const known = matchError(error);
    if (known?.kind !== "not found") throw mapToStandardError(error, { known });
    throw new ResourceNotFoundError(`${name} was not found`, { cause: error });
  }
}

/** Returns the one resource that a read by ID finds. */
export async function readOne<T>(
  name: string,
  call: () => Promise<readonly T[] | undefined>,
): Promise<T> {
  const [entry] = (await readOrMissing(name, call)) ?? [];
  if (!entry) throw new ResourceNotFoundError(`${name} was not found`);
  return entry;
}

/** Makes a call that removes something. Succeeds when it is already gone. */
export async function remove(call: () => Promise<unknown>): Promise<void> {
  try {
    await call();
  } catch (error) {
    const known = matchError(error);
    if (known?.kind === "not found") return;
    throw mapToStandardError(error, { known });
  }
}

// About 7 minutes, as each wait is longer, up to a minute.
const RELEASE_WAITS = 11;

/**
 * Makes a call that removes `id`, as `remove` does. Waits while EC2 says that
 * something else uses it. A load balancer, a database or a cache keeps its
 * network interfaces for some minutes after the service has deleted it.
 */
export const removeWhenFree = (
  id: string,
  context: ResourceOperationContext | undefined,
  call: () => Promise<unknown>,
): Promise<void> =>
  keepContext(context, async () => {
    try {
      await remove(call);
    } catch (error) {
      if (
        errorMetadata(error)?.code !== "DependencyViolation" ||
        Number(context?.waits ?? 0) >= RELEASE_WAITS
      ) {
        throw error;
      }
      throw waiting(`other resources to release ${id}`, context);
    }
  });

export async function setTags(
  id: string,
  current: Tags,
  wanted: Tags,
): Promise<void> {
  const ec2 = ec2Client();
  try {
    await replaceTags(current, wanted, {
      // Without a value, EC2 removes the tag whatever its value is.
      untag: (keys) =>
        ec2.deleteTags({
          Resources: [id],
          Tags: keys.map((Key) => ({ Key })),
        }),
      tag: (tags) =>
        ec2.createTags({
          Resources: [id],
          Tags: tagList(tags, "Key", "Value") ?? [],
        }),
    });
  } catch (error) {
    throw mapToStandardError(error);
  }
}

/**
 * Whether EC2 might find the ID of the call later. It can report a new resource
 * as not found for a while. An ID that is wrong fails after about a minute.
 */
export const canAppear = (
  error: unknown,
  context: ResourceOperationContext | undefined,
) =>
  (ResourceNotFoundError.is(error) ||
    matchError(error)?.kind === "not found") &&
  Number(context?.waits ?? 0) < 5;

/**
 * Returns the error to throw for an error of the call that creates a resource.
 * A conflict stays a plain error, so that deploy never takes over a resource.
 */
export function createError(
  error: unknown,
  context: ResourceOperationContext | undefined,
): unknown {
  const known = matchError(error);
  if (known?.kind === "already exists") return error;
  if (canAppear(error, context)) {
    return waiting("EC2 to find a resource that this one needs", context);
  }
  return mapToStandardCreateError(error, { known });
}

/**
 * Makes a create that takes a client token. EC2 returns the same resource for a
 * repeated token. So when no clear answer arrives, the next attempt sends the
 * same token, and can't make a second resource.
 */
export function createOnce<T>(
  context: ResourceOperationContext | undefined,
  create: (ClientToken: string) => Promise<T>,
): Promise<T> {
  // Set only after an attempt that might have made the resource.
  const earlier =
    typeof context?.token === "string" ? context.token : undefined;
  const token = earlier ?? randomUUID();
  return keepContext(context, async () => {
    try {
      return await create(token);
    } catch (error) {
      // EC2 has no capacity, so it made nothing, although the status is 500.
      if (hasNoCapacity(error)) throw mapToStandardError(error);
      if (awsCallMayHaveTakenEffect(error) && Number(context?.waits ?? 0) < 5) {
        throw waiting("EC2 to answer the create", context, { token });
      }
      const thrown = createError(error, context);
      if (!earlier || ResourceOperationPendingError.is(thrown)) throw thrown;
      throw new ResourceCreationUnknownError((error as Error).message, {
        cause: error,
      });
    }
  });
}

export const codeOf = (error: unknown) =>
  (errorMetadata(error) as { code?: string } | undefined)?.code;

const hasNoCapacity = (error: unknown) =>
  codeOf(error) === "InsufficientInstanceCapacity";

/** Reads something that a create needs. Waits if EC2 can't find it yet. */
export async function readNeeded<T>(
  context: ResourceOperationContext | undefined,
  read: () => Promise<T>,
): Promise<T> {
  try {
    return await read();
  } catch (error) {
    if (!canAppear(error, context)) throw error;
    throw waiting("EC2 to find a resource that this one needs", context);
  }
}

/**
 * Makes a create that takes no client token. When no clear answer arrives, the
 * next attempt gets `sent` in its context. It must then look for the resource
 * before it calls this again, because EC2 might have made it.
 */
export async function createSent<T>(
  context: ResourceOperationContext | undefined,
  create: () => Promise<T>,
): Promise<T> {
  try {
    return await create();
  } catch (error) {
    if (awsCallMayHaveTakenEffect(error) && Number(context?.waits ?? 0) < 5) {
      throw waiting("EC2 to answer the create", context, { sent: true });
    }
    const thrown = createError(error, context);
    if (!context?.sent || ResourceOperationPendingError.is(thrown)) {
      throw thrown;
    }
    throw new ResourceCreationUnknownError((error as Error).message, {
      cause: error,
    });
  }
}

/** Deletes something, and waits until EC2 no longer has it. */
export const deleteAndWait = (
  name: string,
  context: ResourceOperationContext | undefined,
  calls: { delete: () => Promise<unknown>; exists: () => Promise<boolean> },
): Promise<void> =>
  keepContext(context, async () => {
    if (!context?.deleting) await remove(calls.delete);
    if (await calls.exists()) {
      throw waiting(`EC2 to delete ${name}`, context, { deleting: true });
    }
  });

/** Whether a read finds the resource. */
export async function isFound(read: () => Promise<unknown>): Promise<boolean> {
  try {
    await read();
    return true;
  } catch (error) {
    if (ResourceNotFoundError.is(error)) return false;
    throw error;
  }
}

/**
 * Configures a resource that the create has just made. EC2 assigned its ID, so
 * a later deploy couldn't find it. The next attempt therefore gets the ID in
 * its context. A refusal deletes the new resource, and so does a read that
 * still can't find it after the last wait.
 */
export async function configureNew(
  id: string,
  context: ResourceOperationContext | undefined,
  calls: {
    configure: () => Promise<unknown>;
    delete: () => Promise<unknown>;
  },
): Promise<void> {
  try {
    await calls.configure();
  } catch (error) {
    if (
      ResourceOperationPendingError.is(error) ||
      matchError(error)?.kind === "retry" ||
      canAppear(error, context) ||
      awsCallMayHaveTakenEffect(error)
    ) {
      throw waiting(`EC2 to configure ${id}`, context, { id });
    }
    // Not a refusal by EC2, such as a run that lost its hold on the deployment.
    if (!errorMetadata(error) && !ResourceNotFoundError.is(error)) throw error;
    try {
      await calls.delete();
    } catch {
      throw new Error(
        `EC2 created ${id}, but Notation couldn't configure it: ${(error as Error).message}. It couldn't delete it either, so delete it yourself before you deploy again.`,
        { cause: error },
      );
    }
    throw error;
  }
}

/** The ID of the resource that an earlier attempt of this create made. */
export const createdId = (context: ResourceOperationContext | undefined) =>
  typeof context?.id === "string" ? context.id : undefined;

/**
 * The reason not to replace a network only because its IPv6 inputs changed. EC2
 * can change them in place, which deploy can't do yet. `others` are the other
 * inputs that force a replace, such as the zone of a subnet. Deploy checks this
 * before it replaces the VPC of a subnet, when `VpcId` is still the old one, so
 * the subnet needs its own `--replace` then.
 */
export function ipv6ReplaceReason<Params extends object>(
  kind: string,
  previous: Partial<Params>,
  desired: Params | undefined,
  { replace, requested }: RejectChangeContext,
  inputs: { ipv6: (keyof Params)[]; others: (keyof Params)[] },
): string | undefined {
  if (!desired || !replace || requested) return undefined;
  const isChanged = (name: keyof Params) => previous[name] !== desired[name];
  const changed = inputs.ipv6.filter(isChanged);
  if (!changed.length || inputs.others.some(isChanged)) return undefined;
  return `Deploy can't change ${changed.join(" and ")} of a ${kind} in place, and a replace would delete the ${kind}. Set it back to the old value in your code. To replace the ${kind} anyway, or together with a resource that it depends on, pass --replace with its ID.`;
}
