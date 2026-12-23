import * as v from "valibot";
import { resource, ResourceNotFoundError } from "@notation/resource";
import { matchError } from "@notation/blueprints-core";
import { values } from "@notation/blueprints-cloudflare/vectorize/index";
import { accountId } from "src/api/client";
import { mapToStandardCreateError, mapToStandardError } from "src/api/errors";
import { vectorize } from "src/api/vectorize";

const metrics = values["config.metric"];
const presets = values["config.preset"];

// The objects are strict because Cloudflare ignores the dimensions and the
// metric of a config that also has a preset.
const configSchema = v.union(
  [
    v.strictObject({
      /**
       * The number of components in each vector, from 32 to 1,536. Cloudflare
       * refuses some sizes in the range, such as 33 and 1,532.
       */
      dimensions: v.pipe(
        v.number(),
        v.integer(),
        v.minValue(32),
        v.maxValue(1536),
      ),
      /** The distance function that a query ranks vectors with. */
      metric: v.picklist(metrics),
    }),
    v.strictObject({
      /** An embedding model, which sets the dimensions and the metric. */
      preset: v.picklist(presets),
    }),
  ],
  `Expected either dimensions and a metric (${metrics.join(", ")}), or only a preset (${presets.join(", ")})`,
);

export type VectorizeIndexConfig = v.InferOutput<typeof configSchema>;

type VectorizeIndexKey = { AccountId: string; IndexName: string };

export type VectorizeIndexSchema = {
  Key: VectorizeIndexKey;
  CreateParams: VectorizeIndexKey & {
    Description?: string;
    Config: VectorizeIndexConfig;
  };
  UpdateParams: {};
  ReadResult: {};
};

const vectorizeIndex = resource<VectorizeIndexSchema>({
  type: "cloudflare/vectorize/VectorizeIndex",
  provider: "@notation/cloudflare/resources",
});

const vectorizeIndexSchema = vectorizeIndex.defineSchema({
  AccountId: {
    propertyType: "param",
    presence: "required",
    immutable: true,
    secondaryKey: true,
    rejectReplace: (previous, desired) =>
      `CLOUDFLARE_ACCOUNT_ID is ${desired}, but this Vectorize index was created in the account ${previous}. An index can't move to another account, and replacing it would delete its vectors. Set CLOUDFLARE_ACCOUNT_ID back to ${previous}. To deploy to the other account, first run \`notation destroy\` with the old account, or deploy to another stage.`,
    value: v.string(),
  },
  /**
   * 2 to 64 lowercase letters, digits, hyphens and underscores. The name
   * starts with a letter, and ends with a letter or a digit.
   */
  IndexName: {
    propertyType: "param",
    presence: "required",
    immutable: true,
    primaryKey: true,
    value: v.pipe(
      v.string(),
      v.regex(
        /^[a-z][a-z0-9_-]{0,62}[a-z0-9]$/,
        "A Vectorize index name must be 2 to 64 lowercase letters, digits, hyphens and underscores, start with a letter, and end with a letter or a digit.",
      ),
    ),
  },
  Description: {
    propertyType: "param",
    presence: "optional",
    immutable: true,
    default: "",
    value: v.string(),
  },
  /**
   * The size of the index's vectors and how a query compares them: either
   * `dimensions` and `metric`, or a `preset`.
   */
  Config: {
    propertyType: "param",
    presence: "required",
    immutable: true,
    value: configSchema,
  },
} as const);

const keyRequest = (key: VectorizeIndexKey) => ({
  account_id: key.AccountId,
  index_name: key.IndexName,
});

/** Returns whether the account has an index with the key's name. */
async function indexExists(key: VectorizeIndexKey): Promise<boolean> {
  try {
    await vectorize.getIndex(keyRequest(key));
    return true;
  } catch (error) {
    const known = matchError(error, vectorize.getIndex);
    if (known?.kind === "not found") return false;
    throw mapToStandardError(error, { known });
  }
}

const alreadyExists = (key: VectorizeIndexKey) =>
  `A Vectorize index named ${key.IndexName} already exists in the Cloudflare account ${key.AccountId}. Give this index another name, or delete the existing index and deploy again.`;

/**
 * A Vectorize index, which stores vectors and finds the ones nearest to a
 * query. Create fails when the account has an index with the name. Cloudflare
 * can't change an index, so a change to any param replaces it, which deletes
 * its vectors. Deploy refuses to do that unless `--override-loss-protection`
 * allows it. Delete deletes the index and its vectors.
 *
 * Follows the blueprint `cloudflare/vectorize/index` at version 1.1.0.
 */
export const VectorizeIndex = vectorizeIndexSchema.defineOperations({
  // Check first, so that deploy doesn't take an existing index over after a
  // create whose outcome is unknown.
  create: async (params) => {
    if (await indexExists(params)) throw new Error(alreadyExists(params));
    try {
      await vectorize.createIndex({
        account_id: params.AccountId,
        name: params.IndexName,
        description: params.Description,
        config: params.Config,
      });
    } catch (error) {
      const known = matchError(error, vectorize.createIndex);
      // A plain error, so that deploy doesn't take the index over: the index
      // may belong to something that notation doesn't manage.
      if (known?.kind === "already exists") {
        throw new Error(alreadyExists(params), { cause: error });
      }
      throw mapToStandardCreateError(error, { known });
    }
  },

  // The read leaves out the description and the config. Both are immutable,
  // and drift in an immutable field plans a replace without calling
  // `rejectChange`. They can only differ when the index was deleted and
  // created again outside notation, and the replace would delete the vectors
  // of that index.
  read: async (key) => {
    if (!(await indexExists(key))) {
      throw new ResourceNotFoundError("Vectorize index was not found");
    }
    return { AccountId: key.AccountId, IndexName: key.IndexName };
  },

  delete: async (key) => {
    try {
      await vectorize.deleteIndex(keyRequest(key));
    } catch (error) {
      const known = matchError(error, vectorize.deleteIndex);
      if (known?.kind === "not found") return;
      throw mapToStandardError(error, { known });
    }
  },

  rejectChange: (_previous, _desired, { replace, requested }) => {
    if (!replace) return undefined;
    const loss =
      "Replacing this Vectorize index deletes it and its vectors, and creates an empty index.";
    // Plan and deploy add how to allow a replace that `--replace` requests.
    return requested
      ? loss
      : `Cloudflare can't change the IndexName, Description or Config of a Vectorize index. ${loss} To keep the vectors, undo the change, or declare another index with a new ID and name. To replace the index, pass its ID to \`notation plan\` with both --replace and --override-loss-protection.`;
  },

  deriveParams: () => ({ AccountId: accountId() }),
});

export type VectorizeIndexInstance = InstanceType<typeof VectorizeIndex>;
