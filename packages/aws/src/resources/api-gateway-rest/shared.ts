import * as v from "valibot";
import type { UpdateStageInput } from "@notation/blueprints-aws-api-gateway";
import { errorMetadata, matchError } from "@notation/blueprints-core";
import {
  containsUnknownAfterApply,
  ResourceNotFoundError,
  sameValue,
  type ResourceOperationContext,
} from "@notation/resource";
import { awsPartition } from "@notation/utils";
import { region } from "src/resources/config";
import {
  awsCallMayHaveTakenEffect,
  mapToStandardCreateError,
  mapToStandardError,
} from "src/resources/utils/errors";
import { removedMember } from "src/resources/utils/removed-member";
import { checkArnParts } from "src/resources/utils/resource-arn";
import { observedSettings } from "src/resources/utils/settings";
import { replaceTags, tagsOfMap, type Tags } from "src/resources/utils/tags";
import { waiting } from "src/resources/utils/wait";
import { apiGatewayClient } from "./client";

export const PROVIDER = "@notation/aws/resources/api-gateway-rest";

type LiveMap = Record<string, unknown> | undefined;

// -- Calls --

const queues = new Map<string, Promise<unknown>>();

/**
 * Runs the changes of one API, one after the other. Deploy changes several
 * parts of an API at once, and API Gateway can refuse concurrent changes.
 */
export function inApiQueue<T>(
  restApiId: string,
  change: () => Promise<T>,
): Promise<T> {
  const previous = queues.get(restApiId) ?? Promise.resolve();
  const current = previous.then(change, change);
  queues.set(restApiId, current);
  return current;
}

/** Says to retry when AWS reports that another change ran at the same time. */
function known(error: unknown) {
  return error instanceof Error &&
    errorMetadata(error)?.status === 409 &&
    /concurrent modification/i.test(error.message)
    ? ({ kind: "retry" } as const)
    : matchError(error);
}

const isMissing = (error: unknown) => known(error)?.kind === "not found";

/** Makes a read. Returns undefined if AWS can't find the resource. */
export async function findLive<T>(
  call: () => Promise<T>,
): Promise<T | undefined> {
  try {
    return await call();
  } catch (error) {
    if (isMissing(error)) return undefined;
    throw mapToStandardError(error, { known: known(error) });
  }
}

/** Makes a read. Throws the error for a missing resource if there is none. */
export async function readLive<T>(
  name: string,
  call: () => Promise<T>,
): Promise<T> {
  const live = await findLive(call);
  if (!live) throw new ResourceNotFoundError(`${name} was not found`);
  return live;
}

/** Makes a call that changes a resource. */
export async function send<T>(call: () => Promise<T>): Promise<T> {
  try {
    return await call();
  } catch (error) {
    throw mapToStandardError(error, { known: known(error) });
  }
}

/** Makes a call that removes something. Succeeds when it is already gone. */
export async function remove(call: () => Promise<unknown>): Promise<void> {
  try {
    await call();
  } catch (error) {
    if (isMissing(error)) return;
    throw mapToStandardError(error, { known: known(error) });
  }
}

/**
 * Makes the call that creates a resource. A conflict stays a plain error, so
 * that deploy never takes over a resource.
 */
export async function create<T>(call: () => Promise<T>): Promise<T> {
  try {
    return await call();
  } catch (error) {
    throw mapToStandardCreateError(error, { known: known(error) });
  }
}

/** Creates a resource whose ID AWS chooses, and returns the ID. */
export async function createWithId(
  name: string,
  call: () => Promise<{ id?: string }>,
): Promise<string> {
  const { id } = await create(call);
  if (id) return id;
  throw new Error(
    `AWS returned no ID for the new ${name}. Check your account before you deploy again.`,
  );
}

/** Refuses to create a resource over one that exists. */
export async function refuseExisting(
  name: string,
  read: () => Promise<unknown>,
): Promise<void> {
  if (!(await findLive(read))) return;
  throw new Error(
    `Refusing to take over an existing ${name}. An interrupted deploy can have made it. If it is yours and nothing uses it, delete it and deploy again.`,
  );
}

/**
 * Configures a resource that the create has just made. A later deploy would
 * refuse it or make another one, so the next attempt gets `made` in its
 * context. If AWS refuses the settings, it deletes the new resource.
 */
export async function configureNew(
  label: string,
  context: ResourceOperationContext | undefined,
  made: ResourceOperationContext,
  calls: {
    configure: () => Promise<unknown>;
    delete: () => Promise<unknown>;
  },
): Promise<void> {
  try {
    await calls.configure();
  } catch (error) {
    if (known(error)?.kind === "retry" || awsCallMayHaveTakenEffect(error)) {
      throw waiting(`AWS to configure ${label}`, context, made);
    }
    // Not a refusal by AWS, such as a run that lost its hold on the deployment.
    if (!errorMetadata(error)) throw error;
    try {
      await calls.delete();
    } catch {
      throw new Error(
        `AWS created ${label}, but Notation couldn't configure it: ${(error as Error).message}. It couldn't delete it either, so delete it yourself before you deploy again.`,
        { cause: error },
      );
    }
    throw error;
  }
}

// -- Tags --

/** Makes the tags of the resource at the path of an ARN equal to `wanted`. */
export async function setTags(
  path: string,
  live: Record<string, string> | undefined,
  wanted: Tags = {},
): Promise<void> {
  const client = apiGatewayClient();
  const resourceArn = `arn:${awsPartition(region())}:apigateway:${region()}::${path}`;
  await send(() =>
    replaceTags(tagsOfMap(live), wanted, {
      untag: (tagKeys) => client.untagResource({ resourceArn, tagKeys }),
      tag: (tags) => client.tagResource({ resourceArn, tags }),
    }),
  );
}

/** Returns a part of an ARN. Throws if it could name another resource. */
export function arnPart(name: string, value: string): string {
  checkArnParts({ [name]: value });
  return value;
}

// -- Updates --

/** A step of an update. API Gateway takes them as JSON Patch operations. */
export type Operation = NonNullable<
  UpdateStageInput["patchOperations"]
>[number];

export type Field = {
  /** Where the value is, as a JSON Pointer. */
  path: string;
  /** Whether AWS documents that an update can remove the value. */
  removable?: true;
  /** Whether AWS has a value of its own when the config sets none. */
  hasDefault?: true;
};

/** Escapes a name for a JSON Pointer, such as `application~1json`. */
export const pointer = (name: string) =>
  name.replace(/~/g, "~0").replace(/\//g, "~1");

const isSet = (value: unknown) =>
  value !== undefined && value !== null && value !== "";

/** Returns the operations for the params in the patch that have one value. */
export function fieldOperations(
  fields: Record<string, Field>,
  patch: object,
  params: object,
  live: object,
): Operation[] {
  return Object.entries(fields).flatMap(([name, field]): Operation[] => {
    if (!(name in patch)) return [];
    const wanted = (params as Record<string, unknown>)[name];
    const current = (live as Record<string, unknown>)[name];
    const { path } = field;
    if (wanted !== undefined && wanted !== null) {
      if (sameValue(wanted, current)) return [];
      const op = field.removable && !isSet(current) ? "add" : "replace";
      return [{ op, path, value: String(wanted) }];
    }
    if (!isSet(current) || field.hasDefault) return [];
    if (!field.removable) throw new Error(keepsValue(name));
    return [{ op: "remove", path }];
  });
}

/** Returns the operations that change the members of an object. */
export function memberOperations(
  path: string,
  wanted: object | undefined,
  live: object | undefined,
  { add = "add" }: { add?: "add" | "replace" } = {},
): Operation[] {
  return Object.entries(wanted ?? {}).flatMap(([name, value]): Operation[] => {
    const current = (live as LiveMap)?.[name];
    if (value === undefined || sameValue(value, current)) return [];
    return [
      {
        op: isSet(current) ? "replace" : add,
        path: `${path}/${name}`,
        value: String(value),
      },
    ];
  });
}

/** Returns the operations for the params in the patch that are maps. */
export const mapFieldOperations = (
  paths: Record<string, string>,
  patch: object,
  params: object,
  live: object,
): Operation[] =>
  Object.entries(paths).flatMap(([name, path]) =>
    name in patch
      ? mapOperations(
          path,
          (params as Record<string, LiveMap>)[name],
          (live as Record<string, LiveMap>)[name],
        )
      : [],
  );

/** Returns the operations that make a map equal to `wanted`. */
export function mapOperations(
  path: string,
  wanted: object | undefined,
  live: object | undefined,
): Operation[] {
  const current = (live ?? {}) as Record<string, unknown>;
  const at = (name: string) => `${path}/${pointer(name)}`;
  return [
    ...Object.entries(wanted ?? {}).flatMap(([name, value]): Operation[] => {
      const exists = Object.hasOwn(current, name);
      // API Gateway can return null for a value that is an empty text.
      if (exists && sameValue(value, current[name] ?? "")) return [];
      return [
        { op: exists ? "replace" : "add", path: at(name), value: `${value}` },
      ];
    }),
    ...Object.keys(current)
      .filter((name) => !Object.hasOwn(wanted ?? {}, name))
      .map((name): Operation => ({ op: "remove", path: at(name) })),
  ];
}

/**
 * Returns the operations that make a list have the entries of `wanted`. An
 * entry is the `value` of the operation, or the last part of its path.
 */
export function listOperations(
  path: string,
  wanted: readonly string[] = [],
  live: readonly string[] = [],
  entryIn: "value" | "path" = "value",
): Operation[] {
  const entry = (op: "add" | "remove", value: string): Operation =>
    entryIn === "value"
      ? { op, path, value }
      : { op, path: `${path}/${pointer(value)}` };
  return [
    ...wanted.filter((e) => !live.includes(e)).map((e) => entry("add", e)),
    ...live.filter((e) => !wanted.includes(e)).map((e) => entry("remove", e)),
  ];
}

/** Sends the operations, unless there is nothing to change. */
export async function sendPatch(
  patchOperations: Operation[],
  call: (input: { patchOperations: Operation[] }) => Promise<unknown>,
): Promise<void> {
  if (patchOperations.length > 0) await send(() => call({ patchOperations }));
}

// -- Loss protection --

const keepsValue = (param: string) =>
  `AWS doesn't document how to remove ${param}, so API Gateway would keep it. Set ${param} to the value that you want instead of removing it.`;

/**
 * Refuses to remove a param that API Gateway would keep. A param in `whole`
 * can go as a whole, but not one of its members.
 */
export function refuseRemoval(
  previous: object,
  desired: object | undefined,
  params: readonly string[],
  whole: readonly string[] = [],
): string | undefined {
  if (!desired) return undefined;
  const before = previous as Record<string, unknown>;
  const after = desired as Record<string, unknown>;
  for (const name of [...params, ...whole]) {
    if (whole.includes(name) && after[name] === undefined) continue;
    const removed = removedMember(before[name], after[name], name);
    if (removed) return keepsValue(removed);
  }
  return undefined;
}

/** Whether the config now has another value. False while it isn't known yet. */
export const isOther = (previous: unknown, desired: unknown) =>
  desired !== undefined &&
  !containsUnknownAfterApply(desired) &&
  !sameValue(previous, desired);

/** Returns the names of the fields that an update can't remove. */
export const fixedNames = (fields: Record<string, Field>) =>
  Object.keys(fields).filter((name) => !fields[name]!.removable);

/** The message for a param that an update can't change. */
export const fixedParam = (param: string, advice: string) => () =>
  `Notation can't change ${param}. ${advice}`;

// -- Reads --

/** Stands for a live text that the config doesn't have. It can be a secret. */
export const HIDDEN = "(hidden)";

/**
 * Returns the live entries of a map. The result goes into the state, so a text
 * that differs from the config is hidden.
 */
export function observedMap(
  live: object | undefined,
  config: object | undefined,
): Record<string, unknown> {
  const wanted = (config ?? {}) as Record<string, unknown>;
  return Object.fromEntries(
    Object.entries(live ?? {}).map(([name, value]) => {
      const text = value ?? "";
      const shown = typeof text !== "string" || text === wanted[name];
      return [name, shown ? text : HIDDEN];
    }),
  );
}

/**
 * Returns the live values of the params that the config sets. The entries of
 * the params in `maps` are all compared, so that deploy removes others.
 */
export function observe<Params extends object>(
  params: Params | undefined,
  live: { [Name in keyof Params]?: unknown },
  maps: readonly (keyof Params)[] = [],
): Partial<Params> {
  const names = (Object.keys(live) as (keyof Params)[]).filter(
    (name) => !maps.includes(name),
  );
  const result = observedSettings(names, live as Params, params);
  for (const name of maps) {
    const config = params?.[name];
    if (config === undefined) continue;
    result[name] = observedMap(
      live[name] as object,
      config as object,
    ) as Params[typeof name];
  }
  return result;
}

/** Returns the text of the config if it is the same JSON as the live one. */
export function observedJson(
  live: string | undefined,
  config: string | undefined,
  form: (value: unknown) => unknown = (value) => value,
): string | undefined {
  if (live === undefined || config === undefined) return live;
  const [a, b] = [parsed(live), parsed(config)];
  return a !== undefined && sameValue(form(a), form(b)) ? config : live;
}

export function parsed(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

// -- Secrets --

/** Ends the error for a credential in a param that the state holds as text. */
export const PLAIN_ONLY =
  "Notation stores this param in its state, and API Gateway returns it as plain text.";

/**
 * Throws if an entry of a param for secrets is plain text, which would end up
 * in the state. A credential is a getter in the config that `deriveParams`
 * receives, and so is a value that deploy doesn't know yet.
 */
export function refusePlainSecrets(config: object, param: string): string[] {
  const property = Object.getOwnPropertyDescriptor(config, param);
  const entries = property?.value as object | undefined;
  for (const name of Object.keys(entries ?? {})) {
    refusePlainSecret(entries!, name, `${param}["${name}"]`);
  }
  return Object.keys(entries ?? {});
}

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

const SECRET_NAME =
  /secret|passw|token|credential|authorization|api[-_]?key|private[-_]?key|x-origin|verif/i;

/**
 * Refuses a name that stands for a secret in a param that the state holds as
 * plain text, and one that the param for secrets also has.
 */
export function checkPlainName(
  label: string,
  name: string,
  secretNames: readonly string[],
  secretParam: string,
): void {
  const same = (other: string) => other.toLowerCase() === name.toLowerCase();
  if (secretNames.some(same)) {
    throw new Error(
      `${name} is in both ${label} and ${secretParam}. Keep one of them.`,
    );
  }
  if (!SECRET_NAME.test(name)) return;
  throw new Error(
    `${name} can hold a secret, and Notation would store its value in the state. Move it from ${label} to ${secretParam}, with a credential as its value.`,
  );
}

/**
 * Returns the secrets to send. Deploy gives an update only the ones that
 * changed. Throws if it needs another one, because someone removed it.
 */
export function changedSecrets(
  param: string,
  wanted: Record<string, string | undefined> | undefined,
  exists: (name: string) => boolean,
): Record<string, string> {
  return Object.fromEntries(
    Object.entries(wanted ?? {}).flatMap(([name, value]) => {
      if (value !== undefined) return [[name, value]];
      if (exists(name)) return [];
      throw new Error(
        `API Gateway no longer has ${param}["${name}"], and Notation doesn't keep its value. Deploy a new version of the secret.`,
      );
    }),
  );
}

/** Returns the secrets that AWS still has, without their values. */
export const observedSecrets = (
  config: Record<string, string>,
  exists: (name: string) => boolean,
): Record<string, string> =>
  Object.fromEntries(Object.entries(config).filter(([name]) => exists(name)));

// -- Items that several schemas have --

/** A param that names the parent of a resource, and is a part of its key. */
export const parentId = {
  propertyType: "param",
  presence: "required",
  immutable: true,
  secondaryKey: true,
  value: v.string(),
} as const;

/** An ID that AWS chooses. */
export const ownId = {
  propertyType: "computed",
  presence: "required",
  primaryKey: true,
  value: v.string(),
} as const;

export const optionalText = {
  propertyType: "param",
  presence: "optional",
  value: v.string(),
} as const;

/** A map from a name to a text. */
export const textMap = {
  propertyType: "param",
  presence: "optional",
  value: v.record(v.string(), v.string()),
} as const;

/** A map from the name of a parameter to whether it is required. */
export const flagMap = {
  propertyType: "param",
  presence: "optional",
  value: v.record(v.string(), v.boolean()),
} as const;

export const tags = {
  propertyType: "param",
  presence: "optional",
  default: {},
  value: v.record(v.string(), v.string()),
} as const;

/** The method of a request, such as `GET`, or `ANY` for all others. */
export const httpMethod = v.pipe(
  v.string(),
  v.regex(/^[A-Z]+$/, "Expected an HTTP method in capitals, or ANY"),
);

export const statusCode = v.pipe(
  v.string(),
  v.regex(/^[1-5]\d\d$/, 'Expected a status code such as "200"'),
);
