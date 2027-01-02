import * as v from "valibot";
import {
  isPlainObject,
  ResourceNotFoundError,
  type ResourceOperationContext,
} from "@notation/resource";
import { matchError } from "@notation/blueprints-core";
import { change, orMissing } from "src/resources/utils/calls";
import {
  mapToStandardCreateError,
  mapToStandardError,
} from "src/resources/utils/errors";
import { replaceTags, tagsOfMap, type Tags } from "src/resources/utils/tags";
import { keepContext, waiting } from "src/resources/utils/wait";
import { glueClient } from "./client";

/** A name in the Data Catalog, which Glue stores in lowercase. */
export const lowercaseName = v.pipe(
  v.string(),
  v.regex(
    /^[^A-Z\r\n]{1,255}$/,
    "Expected up to 255 characters without uppercase letters, because Glue changes them to lowercase",
  ),
);

/** The name of a registry or a schema. */
export const registryName = v.pipe(
  v.string(),
  v.regex(
    /^[\w$#.-]{1,255}$/,
    "Expected up to 255 letters, digits and - _ $ # .",
  ),
);

/** Glue refuses an empty description of a registry or a schema. */
export const registryDescription = v.pipe(
  v.string(),
  v.minLength(1),
  v.maxLength(2048),
);

/**
 * The catalog of an account. Other catalogs, such as one of Amazon S3 Tables,
 * belong to a store, where a delete can also delete the data.
 */
export const accountCatalogId = v.pipe(
  v.string(),
  v.regex(/^\d{12}$/, "Expected an account ID with 12 digits"),
);

const SECRET_NAME =
  /passw|pwd|secret|token|credential|private[-_.]?key|access[-_.]?key|api[-_.]?key/i;

/**
 * A URL with a password or another secret, such as `jdbc:x://ana:abc@host`,
 * `?sslpassword=abc` or `;trustStorePassword=abc`. Glue fills in `${...}`.
 */
const URL_WITH_PASSWORD =
  /:\/\/[^\s/@]*:[^\s/@]+@|(passw(or)?d|pwd|secret|token|(api|access|private)[-_]?key)\s*=\s*(?!\$\{)[^\s;&)]/i;
/** Oracle's `jdbc:oracle:thin:ana/abc@host`. */
const ORACLE_WITH_PASSWORD = /^jdbc:oracle:[^:]+:[^/@\s]+\/[^@\s]+@/i;

/** Whether the value holds a password, as far as its form shows it. */
const hasPassword = (value: string) =>
  URL_WITH_PASSWORD.test(value) || ORACLE_WITH_PASSWORD.test(value);

/** Text that the state holds as it is, so it can't have a password inside. */
export const plainText = v.pipe(
  v.string(),
  v.check(
    (value) => !hasPassword(value),
    "Expected no password in the value, because Notation would store it in its state",
  ),
);

const isArn = (value: unknown) =>
  typeof value === "string" && value.startsWith("arn:");

/** Free-form settings. Refuses a name that stands for a secret. */
export const plainMap = v.pipe(
  v.record(v.string(), plainText),
  v.check(
    (map) =>
      Object.entries(map).every(
        // The ARN of a secret isn't a secret.
        ([name, value]) => !SECRET_NAME.test(name) || isArn(value),
      ),
    "Expected no secrets, because Notation would store them in its state. Keep them in AWS Secrets Manager",
  ),
);

/** Creates a resource whose name the config sets, unless the name is taken. */
export async function createNew(
  name: string,
  find: () => Promise<unknown>,
  create: () => Promise<unknown>,
): Promise<void> {
  if (await orMissing(find())) {
    throw new Error(
      `Glue already has ${name}, and Notation can't confirm that this deployment created it. If you changed the ID of the resource in your code, change it back. Otherwise, choose another name.`,
    );
  }
  try {
    await create();
  } catch (error) {
    const known = matchError(error);
    // Deploy takes over a resource that is reported as existing.
    if (known?.kind === "already exists") throw error;
    throw mapToStandardCreateError(error, { known });
  }
}

/** Deletes a resource that Glue takes a while to delete. */
export const deleteAndWait = (
  name: string,
  context: ResourceOperationContext | undefined,
  /** Returns the state of the resource, or throws if it is gone. */
  readState: () => Promise<string | undefined>,
  call: () => Promise<unknown>,
): Promise<void> =>
  keepContext(context, async () => {
    let state: string | undefined;
    try {
      state = await readState();
    } catch (error) {
      if (ResourceNotFoundError.is(error)) return;
      throw error;
    }
    if (!context?.deleting && state !== "DELETING") {
      try {
        await call();
      } catch (error) {
        const known = matchError(error);
        if (known?.kind === "not found") return;
        throw mapToStandardError(error, { known });
      }
    }
    throw waiting(`Glue to delete ${name}`, context, { deleting: true });
  });

export const readTags = (ResourceArn: string): Promise<Tags> =>
  change(async () =>
    tagsOfMap((await glueClient().getTags({ ResourceArn })).Tags),
  );

export const setTags = (ResourceArn: string, wanted: Tags = {}) =>
  change(async () => {
    const glue = glueClient();
    const { Tags } = await glue.getTags({ ResourceArn });
    await replaceTags(tagsOfMap(Tags), wanted, {
      untag: (TagsToRemove) =>
        glue.untagResource({ ResourceArn, TagsToRemove }),
      tag: (TagsToAdd) => glue.tagResource({ ResourceArn, TagsToAdd }),
    });
  });

const isMissing = (value: unknown): value is null | undefined =>
  value === undefined || value === null;

const isEmpty = (value: unknown): boolean =>
  value === false ||
  value === "" ||
  (Array.isArray(value) && value.length === 0) ||
  (isPlainObject(value) && Object.values(value).every(isEmpty));

/**
 * Returns the live values of the settings that config sets, without the members
 * that Glue, a crawler or a query engine added. Lists keep their order, because
 * that of columns has a meaning. A value that `plainText` or `plainMap` would
 * refuse is hidden, because the state records what a read returns. It still
 * differs from config, so deploy repairs it.
 */
export function observed<Settings extends object>(
  names: readonly (keyof Settings)[],
  live: { [Name in keyof Settings]?: unknown },
  params: Settings | undefined,
): Partial<Settings> {
  return Object.fromEntries(
    names.flatMap((name) => {
      const wanted = params?.[name];
      // A value that is null is a difference. An undefined one isn't.
      return isMissing(wanted)
        ? []
        : [[name, masked(observedValue(live[name], wanted), wanted) ?? null]];
    }),
  ) as Partial<Settings>;
}

function observedValue(live: unknown, wanted: unknown): unknown {
  if (isMissing(live)) return isEmpty(wanted) ? wanted : undefined;
  if (Array.isArray(live) && Array.isArray(wanted)) {
    return live.length === wanted.length
      ? live.map((entry, index) => observedValue(entry, wanted[index]))
      : live.map((entry) => observedEntry(entry, wanted));
  }
  if (!isPlainObject(live) || !isPlainObject(wanted)) return live;
  return Object.fromEntries(
    Object.entries(wanted).flatMap(([name, value]) => {
      const actual = observedValue(live[name], value);
      return isMissing(actual) ? [] : [[name, actual]];
    }),
  );
}

/** An entry of a list that has more or fewer entries than that of config. */
function observedEntry(live: unknown, wanted: unknown[]): unknown {
  if (!isPlainObject(live)) return live;
  const own =
    typeof live.Name === "string" ? named(wanted, live.Name) : undefined;
  if (own) return observedValue(live, own);
  // Config can't say which Parameters of this entry it knows.
  return Object.fromEntries(
    Object.entries(live).filter(([, member]) => !isPlainObject(member)),
  );
}

const HIDDEN = "(hidden)";

/** Hides the live values that could be a secret, unless config has them. */
function masked(live: unknown, wanted: unknown, name = ""): unknown {
  if (typeof live === "string") {
    if (live === wanted) return live;
    // Config can have plain text under a name such as SECRET_ID only if the
    // schema knows that the setting isn't a secret.
    const knownName = typeof wanted === "string" && !isArn(wanted);
    return hasPassword(live) ||
      (SECRET_NAME.test(name) && !knownName && !isArn(live))
      ? HIDDEN
      : live;
  }
  if (Array.isArray(live)) {
    const entries = Array.isArray(wanted) ? wanted : [];
    return live.map((entry, index) => masked(entry, entries[index], name));
  }
  if (!isPlainObject(live)) return live;
  const members = isPlainObject(wanted) ? wanted : {};
  return Object.fromEntries(
    Object.entries(live).map(([member, value]) => [
      member,
      masked(value, members[member], member),
    ]),
  );
}

/**
 * Returns the texts of a live resource that config doesn't have. An update can
 * send them back, and Glue can quote them in an error.
 */
export function textsOfOthers(live: unknown, config: unknown): string[] {
  const own = new Set(textsIn(config));
  return textsIn(live).filter((text) => !own.has(text));
}

const textsIn = (value: unknown): string[] =>
  typeof value === "string"
    ? [value]
    : Array.isArray(value)
      ? value.flatMap(textsIn)
      : isPlainObject(value)
        ? Object.values(value).flatMap(textsIn)
        : [];

/**
 * Returns a value to send with an update that removes what it leaves out: that
 * of config, with the live members that config never set. Without them, an
 * update would remove what a crawler or a query engine needs, such as the
 * `metadata_location` of an Iceberg table. Entries of a list that have a `Name`,
 * such as columns, also keep these members.
 */
export function withLiveMembers<T>(
  live: T | undefined,
  previous: T | undefined,
  wanted: T | undefined,
): T | undefined {
  return merged(live, previous, wanted) as T | undefined;
}

function merged(live: unknown, previous: unknown, wanted: unknown): unknown {
  if (isMissing(wanted)) {
    if (isMissing(live) || isMissing(previous)) return live ?? undefined;
    // The last deploy set this, or a part of it.
    if (!isPlainObject(live) || !isPlainObject(previous)) return undefined;
    const rest = mergedMembers(live, previous, {});
    return Object.keys(rest).length > 0 ? rest : undefined;
  }
  if (Array.isArray(wanted)) {
    return wanted.map((entry) =>
      isPlainObject(entry) && typeof entry.Name === "string"
        ? merged(named(live, entry.Name), named(previous, entry.Name), entry)
        : entry,
    );
  }
  if (!isPlainObject(wanted)) return wanted;
  return mergedMembers(
    isPlainObject(live) ? live : {},
    isPlainObject(previous) ? previous : {},
    wanted,
  );
}

const mergedMembers = (
  live: Record<string, unknown>,
  previous: Record<string, unknown>,
  wanted: Record<string, unknown>,
): Record<string, unknown> =>
  Object.fromEntries(
    [...new Set([...Object.keys(live), ...Object.keys(wanted)])].flatMap(
      (name) => {
        const value = merged(live[name], previous[name], wanted[name]);
        return value === undefined ? [] : [[name, value]];
      },
    ),
  );

const named = (list: unknown, name: string): unknown =>
  Array.isArray(list)
    ? list.find((entry) => isPlainObject(entry) && entry.Name === name)
    : undefined;
