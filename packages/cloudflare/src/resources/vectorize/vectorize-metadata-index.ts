import * as v from "valibot";
import {
  isUnknownAfterApply,
  resource,
  ResourceNotFoundError,
  ResourceOperationPendingError,
} from "@notation/resource";
import { matchError } from "@notation/blueprints-core";
import type { ListMetadataIndexesOutput } from "@notation/blueprints-cloudflare/vectorize";
import { mapToStandardCreateError, mapToStandardError } from "src/api/errors";
import { vectorize } from "src/api/vectorize";
import { VectorizeIndex, type VectorizeIndexInstance } from "./vectorize-index";

// Cloudflare queues each create and delete, and usually processes it after one
// to three minutes. Deploy makes 30 attempts by default, so it waits for about
// 14 minutes.
//
// After that, the list call returns sometimes the old list and sometimes the
// new one, for up to 23 seconds in the blueprint's tests. So a change counts as
// processed when two checks in a row show it. The interval has to stay longer
// than that time.
const CHECK_INTERVAL_MS = 30_000;

// Cloudflare drops a queued create without an error when the creates queued
// before it bring the index to this many metadata indexes.
const MAX_METADATA_INDEXES = 10;

// Cloudflare also accepts other spellings, such as `String` and `bool`. They
// are left out, because a change from one spelling to another would replace
// the metadata index.
const indexTypes = ["string", "number", "boolean"] as const;

type IndexType = (typeof indexTypes)[number];

type StoredMetadataIndex = ListMetadataIndexesOutput["metadataIndexes"][number];

// The spelling that Cloudflare returns, whichever one the create sent.
const storedTypes: Record<IndexType, StoredMetadataIndex["indexType"]> = {
  string: "String",
  number: "Number",
  boolean: "Bool",
};

type VectorizeMetadataIndexKey = {
  AccountId: string;
  IndexName: string;
  PropertyName: string;
};

export type VectorizeMetadataIndexSchema = {
  Key: VectorizeMetadataIndexKey;
  CreateParams: VectorizeMetadataIndexKey & { IndexType: IndexType };
  UpdateParams: {};
  ReadResult: {};
};

export type VectorizeMetadataIndexDependencies = {
  index: VectorizeIndexInstance;
};

const vectorizeMetadataIndex = resource<VectorizeMetadataIndexSchema>({
  type: "cloudflare/vectorize/VectorizeMetadataIndex",
  provider: "@notation/cloudflare/resources",
  deletes: "index of existing vectors",
  // An index created again under the same name has no metadata indexes.
  blocksDeleteOf: [VectorizeIndex.type],
  readLagsCreate: true,
});

const vectorizeMetadataIndexSchema = vectorizeMetadataIndex.defineSchema({
  AccountId: {
    propertyType: "param",
    presence: "required",
    immutable: true,
    secondaryKey: true,
    value: v.string(),
  },
  IndexName: {
    propertyType: "param",
    presence: "required",
    immutable: true,
    secondaryKey: true,
    value: v.string(),
  },
  /**
   * The metadata property to index, such as `category`. A dot separates a
   * nested property from its parent, as in `product.category`. Only one level
   * of nesting can be indexed.
   */
  PropertyName: {
    propertyType: "param",
    presence: "required",
    immutable: true,
    primaryKey: true,
    value: v.pipe(
      v.string(),
      v.minLength(1, "A metadata property name can't be empty."),
      v.maxBytes(
        512,
        "A metadata property name can be at most 512 bytes in UTF-8.",
      ),
      v.regex(
        /^[^$]/,
        "A metadata property name can't start with a dollar sign.",
      ),
      v.excludes('"', "A metadata property name can't contain a double quote."),
      v.regex(
        /^[^.]+(\.[^.]+)?$/,
        "A metadata property name can contain one dot, between a parent and a nested property, such as product.category.",
      ),
    ),
  },
  /** The type of the property's values. */
  IndexType: {
    propertyType: "param",
    presence: "required",
    immutable: true,
    value: v.picklist(indexTypes),
  },
} as const);

const indexRequest = (key: VectorizeMetadataIndexKey) => ({
  account_id: key.AccountId,
  index_name: key.IndexName,
});

/**
 * Returns the metadata indexes that Cloudflare has processed, or `undefined`
 * when the Vectorize index doesn't exist.
 */
async function listMetadataIndexes(
  key: VectorizeMetadataIndexKey,
): Promise<StoredMetadataIndex[] | undefined> {
  try {
    const { metadataIndexes } = await vectorize.listMetadataIndexes(
      indexRequest(key),
    );
    return metadataIndexes;
  } catch (error) {
    const known = matchError(error, vectorize.listMetadataIndexes);
    if (known?.kind === "not found") return undefined;
    throw mapToStandardError(error, { known });
  }
}

const nameOf = (key: VectorizeMetadataIndexKey) =>
  `metadata index on ${JSON.stringify(key.PropertyName)} of the Vectorize index ${key.IndexName}`;

const alreadyExists = (key: VectorizeMetadataIndexKey) =>
  `The ${nameOf(key)} already exists. If a previous deploy failed partway, it may be the one that deploy created. Delete it, wait until Cloudflare no longer lists it, then deploy again.`;

/**
 * Returns the pending error of an attempt that waits for Cloudflare to process
 * a queued create or delete. Its callback context tells the next attempt that
 * the call was sent, so that the attempt only reads the list. `Seen` is true
 * when the list showed the change in this attempt.
 */
const queued = (
  message: string,
  { seen = false, cause }: { seen?: boolean; cause?: unknown } = {},
) =>
  new ResourceOperationPendingError(message, {
    cause,
    retryAfterMs: CHECK_INTERVAL_MS,
    callbackContext: { Queued: true, Seen: seen },
  });

/**
 * Lists the metadata indexes in an attempt that waits. An error of the call
 * becomes a pending error, because the create or delete was already sent, and
 * a failed read says nothing about it.
 */
async function listWhileQueued(
  key: VectorizeMetadataIndexKey,
): Promise<StoredMetadataIndex[] | undefined> {
  try {
    return await listMetadataIndexes(key);
  } catch (error) {
    throw queued(error instanceof Error ? error.message : String(error), {
      cause: error,
    });
  }
}

/**
 * Returns when the list has the metadata index of a queued create, and `seen`
 * says that the attempt before also found it. Throws a pending error until
 * then, and a plain error when the create can no longer make the metadata
 * index.
 */
async function checkCreated(
  params: VectorizeMetadataIndexKey & { IndexType: IndexType },
  seen: boolean,
): Promise<void> {
  const notYet = `Cloudflare hasn't created the ${nameOf(params)} yet.`;
  const stored = await listWhileQueued(params);
  if (!stored) {
    throw new Error(
      `The Vectorize index ${params.IndexName} was deleted before Cloudflare created its metadata index on ${JSON.stringify(params.PropertyName)}.`,
    );
  }
  const created = stored.find(
    (entry) => entry.propertyName === params.PropertyName,
  );
  if (created) {
    // When several creates of a property are queued, Cloudflare applies the
    // first one and drops the others.
    if (created.indexType === storedTypes[params.IndexType]) {
      if (seen) return;
      throw queued(notYet, { seen: true });
    }
    throw new Error(
      `The type in config is ${params.IndexType}, and Cloudflare has the type ${created.indexType}. ${alreadyExists(params)}`,
    );
  }
  if (stored.length >= MAX_METADATA_INDEXES) {
    throw new Error(
      `Cloudflare didn't create the ${nameOf(params)}, because a Vectorize index can have at most ${MAX_METADATA_INDEXES} metadata indexes. Remove one, wait until Cloudflare no longer lists it, then deploy again.`,
    );
  }
  throw queued(notYet);
}

/**
 * A metadata index of a Vectorize index, which lets a query filter vectors by
 * a metadata property. It covers only the vectors that are inserted or
 * upserted after it is created. A Vectorize index can have ten of them.
 *
 * Cloudflare queues each create and delete, and both operations wait until
 * Cloudflare has processed the change, which usually takes a few minutes.
 * Create fails when the property already has a metadata index.
 *
 * Cloudflare can't change a metadata index, so a change to a param needs a
 * replace, and the new metadata index doesn't cover the vectors that are
 * already stored. Plan and deploy refuse such a replace unless both
 * `--replace` and `--override-loss-protection` name the metadata index. They
 * allow a replace that is only needed because the Vectorize index is replaced.
 *
 * Follows the blueprint `cloudflare/vectorize/metadata-index` at version 1.5.0.
 */
export const VectorizeMetadataIndex = vectorizeMetadataIndexSchema
  .defineOperations({
    // Check for an existing metadata index first. When the outcome of the
    // create call is unknown, such as after a timeout, deploy looks for the
    // metadata index and takes it over. Without the check, that one could
    // have existed before the call.
    //
    // If deploy stops while the create is queued, the next deploy sends the
    // create again. Cloudflare accepts it, and drops it when it has processed
    // the first one.
    create: async (params, context) => {
      if (context?.Queued) return checkCreated(params, context.Seen === true);

      const stored = await listMetadataIndexes(params);
      if (stored?.some((entry) => entry.propertyName === params.PropertyName)) {
        throw new Error(alreadyExists(params));
      }
      try {
        await vectorize.createMetadataIndex({
          ...indexRequest(params),
          propertyName: params.PropertyName,
          indexType: params.IndexType,
        });
      } catch (error) {
        const known = matchError(error, vectorize.createMetadataIndex);
        // The check above found no metadata index, so this one is most likely
        // from an earlier attempt of this create whose response was lost. The
        // list can lack it for some seconds. Wait for it, as after a create.
        //
        // When the index is full, Cloudflare answers a quota error for a
        // property that has a metadata index too. If the check found room, the
        // list is behind, and the one that it lacks can be this one.
        const mayExist =
          known?.kind === "already exists" ||
          (known?.kind === "quota" &&
            (stored?.length ?? 0) < MAX_METADATA_INDEXES);
        if (!mayExist) throw mapToStandardCreateError(error, { known });
      }
      throw queued(`Cloudflare hasn't created the ${nameOf(params)} yet.`);
    },

    // Return only the key, and leave out the type. Drift in an immutable field
    // plans a replace, and `rejectChange` isn't called for that replace. If
    // the metadata index was created again outside notation with another type,
    // deploy would then replace it with one that doesn't cover the vectors
    // that are already stored.
    read: async (key) => {
      const stored = await listMetadataIndexes(key);
      if (!stored?.some((entry) => entry.propertyName === key.PropertyName)) {
        throw new ResourceNotFoundError("Vectorize metadata index not found");
      }
      return {
        AccountId: key.AccountId,
        IndexName: key.IndexName,
        PropertyName: key.PropertyName,
      };
    },

    // Wait until Cloudflare has processed the delete. Until then, Cloudflare
    // refuses a create for the same property, which a replace sends next.
    delete: async (key, _state, context) => {
      const notYet = `Cloudflare hasn't deleted the ${nameOf(key)} yet.`;
      if (!context?.Queued) {
        try {
          await vectorize.deleteMetadataIndex({
            ...indexRequest(key),
            propertyName: key.PropertyName,
          });
        } catch (error) {
          const known = matchError(error, vectorize.deleteMetadataIndex);
          if (known?.kind === "not found") return;
          throw mapToStandardError(error, { known });
        }
        throw queued(notYet);
      }

      const stored = await listWhileQueued(key);
      if (!stored) return;
      if (stored.some((entry) => entry.propertyName === key.PropertyName)) {
        throw queued(notYet);
      }
      if (!context.Seen) throw queued(notYet, { seen: true });
    },

    rejectChange: (previous, desired, { replace, requested }) => {
      if (!replace) return undefined;
      // The metadata index can also be replaced only because its Vectorize
      // index is. Its own params are then the same, and at plan the name of
      // the Vectorize index is unknown. The new Vectorize index is empty, so
      // that replace loses nothing.
      const changed = (
        ["IndexName", "PropertyName", "IndexType"] as const
      ).some(
        (name) =>
          !isUnknownAfterApply(desired?.[name]) &&
          desired?.[name] !== previous[name],
      );
      if (!changed && !requested) return undefined;
      const message =
        "Cloudflare can't change a metadata index, so a replace deletes it and creates one that doesn't cover the vectors that are already stored. Until you upsert those vectors again, a filter treats them as if they didn't have the property.";
      // For a requested replace, the reconciler adds how to allow it.
      return requested
        ? message
        : `${message} To replace it anyway, run \`notation plan\` with --replace and --override-loss-protection.`;
    },
  })
  .requireDependencies<VectorizeMetadataIndexDependencies>()
  .deriveParams(async ({ deps }) => ({
    AccountId: deps.index.outputRef("AccountId"),
    IndexName: deps.index.outputRef("IndexName"),
  }));

export type VectorizeMetadataIndexInstance = InstanceType<
  typeof VectorizeMetadataIndex
>;
