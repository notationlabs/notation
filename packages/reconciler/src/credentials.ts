import { createHash, randomUUID } from "node:crypto";
import {
  credentialMarker,
  credentialNames,
  findCredentialMarkers,
  forcesReplacement,
  forEachOutputRef,
  isCredentialMarker,
  isCredentialRef,
  isCredentialSource,
  isPlainObject,
  mapCredentialMarkers,
  resourceName,
  clearSensitiveValues,
  containsSensitiveMarker,
  revealSensitive,
  toComparableParams,
  validateValues,
  type BaseResource,
  type CredentialMarker,
  type RecordedOutputs,
} from "@notation/resource";
import { isCreatingRecord, type StateNode } from "@notation/state";
import { recordSecretValue, setEntry, sortedJson } from "@notation/utils";
import type { CredentialConsumers } from "./apply-graph";
import { revealForCall } from "./sensitive";
import { readPlanParams } from "./sensitive-outputs";

// The values of credentials, by version. They are kept here only, for the
// life of the process, so a deploy in a new process starts with none. A
// process runs one deploy, so a value held here is one that this deploy
// obtained, and deploy gives it to a consumer without minting another.
const held = new Map<string, unknown>();

// The error that an operation of each resource throws when it reveals a
// credential that deploy cannot get, by the credential's resource and name.
const unobtainable = new WeakMap<BaseResource, Map<string, Error>>();

/**
 * Sets the error that `revealCredentials` throws when an operation of
 * `taker` receives the credential `name` of `resource` and deploy holds no
 * value for it.
 */
export function deferUnobtainable(
  taker: BaseResource,
  resource: string,
  name: string,
  error: Error,
): void {
  if (!unobtainable.has(taker)) unobtainable.set(taker, new Map());
  unobtainable.get(taker)!.set(`${resource}.${name}`, error);
}

/**
 * Keeps a credential's value in memory, and returns the version that names
 * it: `version`, or a new one. Every string in the value is removed from
 * error messages from then on.
 */
export function holdCredential(
  value: unknown,
  version: string = randomUUID(),
): string {
  recordSecretStrings(value);
  held.set(version, value);
  return version;
}

/**
 * The version of a source's credential: a SHA-256 of the source's ID, the
 * credential's name, its comparable params and its revision. A source with
 * the same params and revision gives the same version in every deploy, so
 * loading the value again changes no resource that takes it.
 */
export function computeSourceCredentialVersion(
  source: BaseResource,
  name: string,
  params: Record<string, unknown>,
  revision: unknown,
): string {
  const previous = createHash("sha256")
    .update(
      sortedJson.encode([
        resourceName(source.qualifiedId),
        name,
        // Versions from before state had markers were made from the values.
        revealForCall(source, toComparableParams(source.schema, params)),
        revealForCall(source, revision),
      ]),
    )
    .digest("hex");
  // A run of v0.40 recorded `previous`. The ID upgrade qualifies it later.
  return source.id === source.qualifiedId
    ? qualifySourceVersion(source.id, previous)
    : previous;
}

// Two products can now share a declaration ID. They must not share a slot
// in the credential cache. The upgrade can compute this from the old marker
// without loading any secrets.
export function qualifySourceVersion(id: string, previous: string): string {
  return createHash("sha256")
    .update(sortedJson.encode([id, previous]))
    .digest("hex");
}

/** Removes every string in `value` from error messages from now on. */
export function recordSecretStrings(value: unknown): void {
  if (typeof value === "string") recordSecretValue(value);
  else if (value && typeof value === "object") {
    Object.values(value).forEach(recordSecretStrings);
  }
}

export function holdsCredential(version: string | null): boolean {
  return version !== null && held.has(version);
}

// The version that replaced each version whose value was lost.
const replacedBy = new Map<string, string>();

/**
 * Makes `revealCredentials` give the value of `next` for `version`, whose
 * value was lost with an earlier process. An operation that the process had
 * started with `version` can then finish. `holdsCredential` stays false for
 * `version`, so that a replay still finds the rotation that made `next`.
 */
export function replaceLostCredential(version: string, next: string): void {
  replacedBy.set(version, next);
}

/** Forgets every value, also those of sensitive fields. For tests. */
export function clearHeldCredentials(): void {
  held.clear();
  replacedBy.clear();
  clearSensitiveValues();
}

/**
 * `output` with a marker for each credential of the resource that it lacks.
 * The marker has no version, so deploy gets a new value before a resource
 * takes the credential.
 */
export function addCredentialMarkers(
  resource: BaseResource,
  output: Record<string, unknown>,
): Record<string, unknown> {
  const markers: Record<string, unknown> = {};
  for (const name of credentialNames(resource.schema)) {
    if (!isCredentialMarker(output[name])) {
      markers[name] = credentialMarker(resource.id, name, null);
    }
  }
  return { ...output, ...markers };
}

/**
 * Sets the resource's output from a record or a read, with a marker for each
 * credential. See `addCredentialMarkers`.
 */
export function setRecordedOutput(
  resource: BaseResource,
  output: Record<string, unknown>,
): void {
  resource.setOutput(addCredentialMarkers(resource, output));
}

/** `value` without the properties that are credentials of the resource. */
export function omitCredentials<T extends {} | null | void>(
  resource: BaseResource,
  value: T,
): T {
  if (!value) return value;
  const rest: Record<string, unknown> = { ...value };
  for (const name of credentialNames(resource.schema)) delete rest[name];
  return rest as T;
}

/**
 * The resource's output as `update`, `delete` and `rotate` receive it in
 * `state`: without its own credentials, and with `undefined` in place of
 * each credential that it takes, and of each sensitive value that is only in
 * state.
 */
export function getOperationState(resource: BaseResource): {} {
  return revealSensitive(
    mapCredentialMarkers(
      resource.toState(omitCredentials(resource, resource.output)),
      () => undefined,
    ),
    () => undefined,
  ) as {};
}

/**
 * The params of a state record as `update` receives them in `recorded`. A param
 * that holds a credential or a sensitive value is `undefined`, also if this
 * process has the value, so that an update can't send it back or compare its
 * hash. It leaves out a param that the code left `undefined`, and a name that the
 * schema no longer has, because such a value can be a secret.
 */
export function getRecordedParams(
  resource: BaseResource,
  params: Record<string, unknown>,
): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(params)
      .filter(
        ([name, value]) =>
          value !== undefined && Object.hasOwn(resource.schema, name),
      )
      .map(([name, value]) => {
        const isHidden =
          resource.schema[name]!.sensitive ||
          containsSensitiveMarker(value) ||
          findCredentialMarkers({ [name]: value }).length > 0;
        return [name, isHidden ? undefined : structuredClone(value)];
      }),
  );
}

/** The credential markers in the resource's output. */
export function getCredentialOutputs(
  resource: BaseResource,
): Record<string, unknown> {
  const output = (resource.output ?? {}) as Record<string, unknown>;
  return Object.fromEntries(
    credentialNames(resource.schema)
      .filter((name) => output[name] !== undefined)
      .map((name) => [name, output[name]]),
  );
}

/**
 * Takes the credentials out of a create result, and holds their values.
 * Returns the rest of the result, and the version of each credential. A
 * credential that create did not return gets no version. Nor does one whose
 * value fails its validator, which `invalid` names.
 */
export async function holdCreated(
  resource: BaseResource,
  result: {} | void,
): Promise<{
  key: {} | void;
  credentials?: Record<string, string>;
  invalid?: string[];
}> {
  const names = credentialNames(resource.schema);
  if (names.length === 0 || !result) return { key: result };
  const key: Record<string, unknown> = { ...result };
  const credentials: Record<string, string> = {};
  const invalid: string[] = [];
  for (const name of names) {
    const value = key[name];
    delete key[name];
    if (value === undefined) continue;
    try {
      await validateValues(resource, { [name]: value }, "create");
    } catch {
      invalid.push(name);
      continue;
    }
    credentials[name] = holdCredential(value);
  }
  return { key, credentials, ...(invalid.length > 0 ? { invalid } : {}) };
}

/**
 * Copies a value, with the held value in place of each credential marker.
 * `taker` is the resource whose operation receives the copy. For a marker
 * whose value is not held, it throws the error that `deferUnobtainable` set
 * for `taker`, or a generic one.
 *
 * With `recorded`, a marker that is also at the same path in `recorded` is
 * `undefined` in the copy, as the record of `taker` shows that it already
 * has that version there.
 */
export function revealCredentials<T>(
  value: T,
  taker: BaseResource,
  recorded?: unknown,
): T {
  return mapChangedCredentials(value, recorded, (marker) => {
    const { resource, name, version } = marker.$credential;
    const current = holdsCredential(version)
      ? version
      : (replacedBy.get(version!) ?? null);
    if (!holdsCredential(current)) {
      throw (
        unobtainable.get(taker)?.get(`${resource}.${name}`) ??
        new Error(
          `Deploy holds no value for the credential ${name} of ${resource}`,
        )
      );
    }
    return held.get(current!);
  }) as T;
}

/**
 * The credential markers in `value` that are not at the same path in
 * `recorded`.
 */
export function getChangedCredentials(
  value: unknown,
  recorded: unknown,
): CredentialMarker[] {
  const changed: CredentialMarker[] = [];
  mapChangedCredentials(value, recorded, (marker) => changed.push(marker));
  return changed;
}

/**
 * Copies a value, with `onMarker` applied to each credential marker that
 * differs from the value at the same path in `recorded`. A marker that is
 * the same there is `undefined` in the copy. A marker found at another path
 * does not count: a resource that took the credential under one name has
 * not taken it under another.
 */
function mapChangedCredentials(
  value: unknown,
  recorded: unknown,
  onMarker: (marker: CredentialMarker) => unknown,
): unknown {
  if (isCredentialMarker(value)) {
    return isCredentialMarker(recorded) && isSameMarker(value, recorded)
      ? undefined
      : onMarker(value);
  }
  if (Array.isArray(value)) {
    return value.map((entry, index) =>
      mapChangedCredentials(
        entry,
        Array.isArray(recorded) ? recorded[index] : undefined,
        onMarker,
      ),
    );
  }
  if (isPlainObject(value)) {
    const previous = isPlainObject(recorded) ? recorded : {};
    const mapped: Record<string, unknown> = {};
    for (const [key, entry] of Object.entries(value)) {
      setEntry(
        mapped,
        key,
        mapChangedCredentials(entry, previous[key], onMarker),
      );
    }
    return mapped;
  }
  return value;
}

function isSameMarker(a: CredentialMarker, b: CredentialMarker): boolean {
  return (
    a.$credential.resource === b.$credential.resource &&
    a.$credential.name === b.$credential.name &&
    a.$credential.version === b.$credential.version
  );
}

/**
 * Throws when a `hidden` param of the resource takes a credential. State
 * does not record a hidden param, so every deploy would find that the
 * resource has not taken the credential's value, and rotate it.
 */
export function assertNoHiddenCredential(resource: BaseResource): void {
  for (const [field, value] of Object.entries(resource.config ?? {})) {
    const item = resource.schema[field];
    if (item?.propertyType !== "param" || !item.hidden) continue;
    forEachOutputRef(value, (ref) => {
      if (!isCredentialRef(ref)) return;
      const name = String(ref.path[0]);
      throw new Error(
        `${resource.id} cannot take the credential ${name} of ${ref.resource.id} in ${field}: ${field} is a hidden param, which state does not record`,
      );
    });
  }
}

/**
 * Throws when a param that only a replace changes takes a credential, from
 * config or from a contribution. Such a param is `immutable`, `primaryKey`
 * or `secondaryKey`, or any param of a resource with no `update`. Each new
 * value of the credential would replace the resource, and a rotation for
 * any other consumer gives the credential a new value. Deploy could then
 * destroy the resource and its data without warning. `params` are the
 * params that plan knows, which have a marker for a credential that a
 * function contribution gives.
 */
export function assertNoReplaceOnlyCredential(
  resource: BaseResource,
  params: Record<string, unknown>,
): void {
  // A source is never replaced.
  if (isCredentialSource(resource)) return;
  for (const [field, item] of Object.entries(resource.schema)) {
    if (item.propertyType !== "param") continue;
    if (resource.update && !forcesReplacement(item)) continue;
    const taken = [
      ...resource
        .getOutputRefs({ param: field })
        .filter(isCredentialRef)
        .map((ref) => [String(ref.path[0]), ref.resource.id]),
      ...findCredentialMarkers(params[field]).map(({ $credential }) => [
        $credential.name,
        $credential.resource,
      ]),
    ];
    if (taken.length === 0) continue;
    const [name, producer] = taken[0]!;
    const reason = resource.update
      ? `${field} is a param that only a replace changes`
      : `${resource.type} has no update, so only a replace changes ${field}`;
    throw new Error(
      `${resource.id} cannot take the credential ${name} of ${producer} in ${field}: ${reason}, and each new value of the credential would replace ${resource.id}. Take the credential in a param that an update can change.`,
    );
  }
}

/** The credentials in `markers` whose values are not held, each once. */
export function findUnheldCredentials(
  markers: readonly CredentialMarker[],
): CredentialMarker[] {
  const seen = new Set<string>();
  return markers.filter((marker) => {
    const { resource, name, version } = marker.$credential;
    const id = JSON.stringify([resource, name]);
    if (holdsCredential(version) || seen.has(id)) return false;
    seen.add(id);
    return true;
  });
}

/**
 * The version of each credential marker in `value`, by credential. An
 * operation's step returns this for the params that it sent, so that the
 * journal keeps the versions that reached the provider.
 */
export function getSentVersions(value: unknown): Record<string, string> {
  const versions: Record<string, string> = {};
  for (const { $credential } of findCredentialMarkers(value)) {
    if ($credential.version === null) continue;
    versions[credentialKey($credential)] = $credential.version;
  }
  return versions;
}

/**
 * Copies a value, with each credential marker set to the version that `sent`
 * holds for its credential. The state write of an operation records params
 * through this, so that a redelivery whose step comes from the journal
 * records the versions that the first delivery sent. A redelivery can rotate
 * a credential again, after which the params hold a version that the
 * provider never received.
 *
 * Without `sent`, as for a step recorded before steps returned versions,
 * the value is returned as it is.
 */
export function withSentVersions<T>(
  value: T,
  sent: Record<string, string> | undefined,
): T {
  if (!sent) return value;
  return withCredentialVersions(value, sent);
}

/**
 * Copies a value, with each credential marker set to the version that
 * `versions` holds for its credential, by `credentialKey`. A marker of a
 * credential that `versions` does not name stays as it is.
 */
export function withCredentialVersions<T>(
  value: T,
  versions: Record<string, string>,
): T {
  return mapCredentialMarkers(value, (marker) => {
    const version = versions[credentialKey(marker.$credential)];
    return version === undefined
      ? marker
      : credentialMarker(
          marker.$credential.resource,
          marker.$credential.name,
          version,
        );
  }) as T;
}

/** The key of a credential in a map of versions. */
export function credentialKey({
  resource,
  name,
}: Pick<CredentialMarker["$credential"], "resource" | "name">): string {
  return JSON.stringify([resource, name]);
}

/**
 * The version that the producer's output holds for each of its credentials,
 * by `credentialKey`. A credential with no version is left out.
 */
export function getCredentialVersions(
  producer: BaseResource,
): Record<string, string> {
  const versions: Record<string, string> = {};
  for (const name of credentialNames(producer.schema)) {
    const version = getCredentialVersion(producer, name);
    if (version !== null) {
      versions[credentialKey({ resource: producer.id, name })] = version;
    }
  }
  return versions;
}

/**
 * Copies an update's patch, with each field of `params` added that is not in
 * the patch and takes a credential whose version `recorded` does not hold
 * there. After a rotation, the params and the patch hold the new version.
 * The record of the update holds the params, so a field that takes the
 * rotated credential and is not in the patch would be recorded with a
 * version that the remote never received, while the remote keeps the
 * revoked value.
 *
 * No field that only a replace changes takes a credential, as plan refuses
 * one (see `assertNoReplaceOnlyCredential`), so every field here can be sent
 * in an update.
 */
export function withRotatedFields(
  patch: Record<string, unknown>,
  params: Record<string, unknown>,
  recorded: Record<string, unknown> | undefined,
  resource: BaseResource,
): Record<string, unknown> {
  const added = { ...patch };
  const comparable = toComparableParams(resource.schema, params);
  for (const [name, value] of Object.entries(comparable)) {
    if (name in added) continue;
    if (getChangedCredentials(value, recorded?.[name]).length > 0) {
      added[name] = value;
    }
  }
  return added;
}

/** Whether the resource's config or contributions hold the credential. */
export function takesCredential(
  resource: BaseResource,
  producer: BaseResource,
  name?: string,
): boolean {
  return resource
    .getOutputRefs()
    .some(
      (ref) =>
        ref.resource === producer &&
        isCredentialRef(ref) &&
        (name === undefined || ref.path[0] === name),
    );
}

/** Why a resource needs the value of a credential that deploy does not hold. */
export type CredentialNeed =
  /** The producer's record has no version for the credential. */
  | "no-version"
  /** The consumer has no record. */
  | "consumer-added"
  /** The consumer has a "creating" record. */
  | "consumer-create-unfinished"
  /** Deploy replaces the consumer. */
  | "consumer-replaced"
  /** The consumer's record does not hold the credential's version. */
  | "consumer-behind"
  /**
   * An operation of the consumer receives the value, and the process holds
   * none: the process that received it has ended, as after a crash.
   */
  | "not-held";

/**
 * The reason that a consumer's record gives by itself: the consumer has no
 * record, or a "creating" record.
 */
export function getConsumerNeed(
  record: StateNode | undefined,
): "consumer-added" | "consumer-create-unfinished" | undefined {
  if (!record) return "consumer-added";
  return isCreatingRecord(record) ? "consumer-create-unfinished" : undefined;
}

/**
 * The credentials of `producer` that need a new value, each with the first
 * resource that needs it and the reason. A credential needs a new value
 * when a resource takes it and one of these is true:
 *
 * 1. The output in the producer's record has no version for it.
 * 2. A resource that takes it has no record, or a "creating" record.
 * 3. The record of a resource that takes it does not hold the version at
 *    each path where its params take it, as `getChangedCredentials` compares
 *    them. An earlier deploy failed before it updated the resource, or the
 *    resource now takes the credential under another name, such as a
 *    renamed Worker secret.
 *
 * A source's credential is never in the list: deploy loads its value again.
 */
export async function getCredentialsToMint(
  producer: BaseResource,
  output: Record<string, unknown>,
  consumers: readonly { resource: BaseResource; record?: StateNode }[],
  recordedOutputs: RecordedOutputs,
): Promise<{ name: string; consumer: BaseResource; reason: CredentialNeed }[]> {
  if (isCredentialSource(producer)) return [];
  const planned = new Map<BaseResource, Promise<Record<string, unknown>>>();
  const paramsOf = (resource: BaseResource) => {
    if (!planned.has(resource)) {
      planned.set(resource, readPlanParams(resource, { recordedOutputs }));
    }
    return planned.get(resource)!;
  };
  const needed: {
    name: string;
    consumer: BaseResource;
    reason: CredentialNeed;
  }[] = [];
  for (const name of credentialNames(producer.schema)) {
    const marker = output[name];
    const current =
      isCredentialMarker(marker) && marker.$credential.version !== null
        ? marker
        : null;
    const isThis = ({ $credential }: CredentialMarker) =>
      $credential.resource === producer.id && $credential.name === name;
    for (const { resource, record } of consumers) {
      if (!takesCredential(resource, producer, name)) continue;
      const reason: CredentialNeed | undefined = !current
        ? "no-version"
        : (getConsumerNeed(record) ??
          (getChangedCredentials(
            mapCredentialMarkers(await paramsOf(resource), (found) =>
              isThis(found) ? current : found,
            ),
            record!.params,
          ).some(isThis)
            ? "consumer-behind"
            : undefined));
      if (reason) {
        needed.push({ name, consumer: resource, reason });
        break;
      }
    }
  }
  return needed;
}

/** The version that the producer's output holds for the credential. */
export function getCredentialVersion(
  producer: BaseResource,
  name: string,
): string | null {
  const marker = (producer.output as Record<string, unknown> | null)?.[name];
  return isCredentialMarker(marker) ? marker.$credential.version : null;
}

/** The resources that take a credential of `producer`. */
export function findCredentialConsumers(
  producer: BaseResource,
  resources: readonly BaseResource[],
): BaseResource[] {
  if (credentialNames(producer.schema).length === 0) return [];
  return resources.filter(
    (candidate) =>
      candidate !== producer && takesCredential(candidate, producer),
  );
}

/**
 * The resources in code that take a credential of each resource in code.
 * `rotates` is set for a producer with a `rotate` operation. Only such a
 * producer can change a version that a consumer has taken, so only its
 * consumers get `refresh` nodes. `single` is set for a producer with one
 * credential.
 */
export function credentialConsumers(
  resources: BaseResource[],
): CredentialConsumers[] {
  return resources.flatMap((producer) => {
    const consumers = findCredentialConsumers(producer, resources);
    if (consumers.length === 0) return [];
    return [
      {
        producer: producer.id,
        consumers: consumers.map(({ id }) => id),
        rotates:
          !isCredentialSource(producer) &&
          credentialNames(producer.schema).some((name) =>
            Boolean(producer.rotate?.[name]),
          ),
        single: credentialNames(producer.schema).length === 1,
      },
    ];
  });
}
