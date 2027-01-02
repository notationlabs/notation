import * as v from "valibot";
import { errorMetadata, matchError } from "@notation/blueprints-core";
import {
  isUnknownAfterApply,
  ResourceNotFoundError,
  ResourceOperationPendingError,
  type ResourceOperationContext,
} from "@notation/resource";
import { elasticLoadBalancingV2Client } from "src/resources/elastic-load-balancing-v2/client";
import {
  awsCallMayHaveTakenEffect,
  mapToStandardCreateError,
  mapToStandardError,
} from "src/resources/utils/errors";
import {
  replaceTags,
  tagList,
  tagsOfList,
  type Tags,
} from "src/resources/utils/tags";
import { waiting } from "src/resources/utils/wait";

/** The attributes of a load balancer, a listener or a target group, by key. */
export type Attributes = Record<string, string>;

export const attributesValue = v.record(
  v.pipe(
    v.string(),
    v.regex(
      /^[a-zA-Z0-9._]{1,256}$/,
      "Expected an attribute key of letters, digits, dots and underscores, such as deletion_protection.enabled",
    ),
  ),
  v.pipe(v.string(), v.maxLength(1024)),
);

/** Makes a read. Throws the error for a missing resource if AWS can't find it. */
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

/** Makes a call that changes a resource. */
export async function change<T>(call: () => Promise<T>): Promise<T> {
  try {
    return await call();
  } catch (error) {
    throw mapToStandardError(error);
  }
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

export const readTags = (name: string, arn: string): Promise<Tags> =>
  readOrMissing(name, async () => {
    const { TagDescriptions } =
      await elasticLoadBalancingV2Client().describeTags({
        ResourceArns: [arn],
      });
    return tagsOfList(TagDescriptions?.[0]?.Tags, "Key", "Value");
  });

export async function setTags(
  name: string,
  arn: string,
  wanted: Tags,
): Promise<void> {
  const client = elasticLoadBalancingV2Client();
  const current = await readTags(name, arn);
  await change(() =>
    replaceTags(current, wanted, {
      untag: (TagKeys) => client.removeTags({ ResourceArns: [arn], TagKeys }),
      tag: (tags) =>
        client.addTags({
          ResourceArns: [arn],
          Tags: tagList(tags, "Key", "Value") ?? [],
        }),
    }),
  );
}

type AttributeList = { Key?: string; Value?: string }[];

export const attributeList = (attributes: Attributes) =>
  tagList(attributes, "Key", "Value") ?? [];

export async function readAttributes(
  name: string,
  call: () => Promise<{ Attributes?: AttributeList }>,
): Promise<Attributes> {
  const { Attributes } = await readOrMissing(name, call);
  return Object.fromEntries(
    (Attributes ?? []).flatMap(({ Key, Value }) =>
      Key === undefined ? [] : [[Key, Value ?? ""]],
    ),
  );
}

/**
 * Returns the live values of the attributes that the config sets. AWS returns
 * every attribute, and deploy leaves the others as they are.
 */
export function observedAttributes(
  live: Attributes,
  wanted: Attributes,
): Attributes {
  return Object.fromEntries(
    Object.keys(wanted).flatMap((key) =>
      Object.hasOwn(live, key) ? [[key, live[key]!]] : [],
    ),
  );
}

/** Returns the attributes of `wanted` whose live value is another one. */
export function changedAttributes(
  live: Attributes,
  wanted: Attributes,
): Attributes {
  return Object.fromEntries(
    Object.entries(wanted).filter(([key, value]) => live[key] !== value),
  );
}

/** Refuses to stop managing an attribute, because AWS would keep its value. */
export function rejectAttributeRemoval(
  previous: { Attributes?: Attributes },
  desired: { Attributes?: Attributes },
): string | undefined {
  if (isUnknownAfterApply(desired.Attributes)) return undefined;
  const removed = Object.keys(previous.Attributes ?? {}).find(
    (key) => !Object.hasOwn(desired.Attributes ?? {}, key),
  );
  return (
    removed &&
    `AWS keeps the attribute ${removed} when an update leaves it out. Set the value that you want instead of removing it.`
  );
}

/** Returns the first param of `names` that the config sets no longer. */
export const removedParam = <K extends string>(
  previous: { [name in K]?: unknown },
  desired: { [name in K]?: unknown },
  names: readonly K[],
): K | undefined =>
  names.find(
    (name) => previous[name] !== undefined && desired[name] === undefined,
  );

/**
 * Whether AWS might find the other resource later. A new one can take a while to
 * appear everywhere. An ARN or ID that is wrong fails after about a minute.
 */
export const canWait = (context: ResourceOperationContext | undefined) =>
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
  if (known?.kind === "not found" && canWait(context)) {
    return waiting("AWS to find a resource that this one needs", context);
  }
  return mapToStandardCreateError(error, { known });
}

/** Returns the one ARN in the answer to a create. */
export function onlyArn(
  name: string,
  arns: readonly (string | undefined)[] | undefined,
): string {
  const [arn, ...others] = arns ?? [];
  if (!arn || others.length > 0) {
    throw new Error(
      `AWS returned [${(arns ?? []).join(", ")}] instead of one ARN for the new ${name}. Check your account before you deploy again.`,
    );
  }
  return arn;
}

/** The ARN of the resource that an earlier attempt of this create made. */
export const createdArn = (context: ResourceOperationContext | undefined) =>
  typeof context?.arn === "string" ? context.arn : undefined;

/**
 * Configures a resource that the create has just made. A later deploy would
 * refuse it as one that it doesn't know, so the next attempt gets the ARN in
 * its context. A refusal deletes the new resource.
 */
export async function configureNew(
  arn: string,
  context: ResourceOperationContext | undefined,
  calls: {
    configure: () => Promise<unknown>;
    delete: () => Promise<unknown>;
  },
): Promise<void> {
  try {
    await calls.configure();
  } catch (error) {
    const missing =
      ResourceNotFoundError.is(error) ||
      matchError(error)?.kind === "not found";
    if (
      ResourceOperationPendingError.is(error) ||
      matchError(error)?.kind === "retry" ||
      (missing && canWait(context)) ||
      awsCallMayHaveTakenEffect(error)
    ) {
      throw waiting(`AWS to configure ${arn}`, context, { arn });
    }
    // Not a refusal by AWS, such as a run that lost its hold on the deployment.
    if (!errorMetadata(error) && !missing) throw error;
    try {
      await calls.delete();
    } catch {
      throw new Error(
        `AWS created ${arn}, but Notation couldn't configure it: ${(error as Error).message}. It couldn't delete it either, so delete it yourself before you deploy again.`,
        { cause: error },
      );
    }
    throw error;
  }
}

/** Whether the config sets a param, without reading it. */
export function isSet(config: object, name: string): boolean {
  const property = Object.getOwnPropertyDescriptor(config, name);
  return Boolean(property?.get) || property?.value !== undefined;
}

/**
 * Throws if the config gives a secret as plain text, which would end up in the
 * state. A credential is a getter in the config that `deriveParams` receives,
 * and so is a value that deploy doesn't know yet, which it checks later.
 */
export function refusePlainSecret(
  config: object,
  name: string,
  label = name,
): void {
  const value = Object.getOwnPropertyDescriptor(config, name)?.value;
  if (value === undefined) return;
  throw new Error(
    `${label} must be a credential, such as the credentials.value of a secret. Notation would store plain text in its state.`,
  );
}
