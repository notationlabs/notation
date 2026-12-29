import * as v from "valibot";
import { resource, ResourceNotFoundError } from "@notation/resource";
import { matchError } from "@notation/blueprints-core";
import { values } from "@notation/blueprints-cloudflare/vectorize/index";
import { accountId } from "src/api/client";
import { mapToStandardCreateError, mapToStandardError } from "src/api/errors";
import { vectorize } from "src/api/vectorize";

const metrics = values["config.metric"];
const presets = values["config.preset"];

// The objects are strict, so that a config with a preset and dimensions is
// refused. Cloudflare would accept it, and ignore the dimensions and the
// metric.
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
  deletes: "vectors and metadata",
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
   * The size of the index's vectors, and how a query compares them. Set
   * either `dimensions` and `metric`, or `preset`.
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
  `A Vectorize index named ${key.IndexName} already exists in the Cloudflare account ${key.AccountId}. Give this index another name.`;

/**
 * A Vectorize index, which stores vectors and finds the ones nearest to a
 * query. Create fails when the account already has an index with the name.
 *
 * Cloudflare can't change an index, so a change to a param needs a replace,
 * which deletes the index with its vectors and creates an empty one. Plan and
 * deploy refuse a replace unless both `--replace` and
 * `--override-loss-protection` name the index. They always refuse a change of
 * account. This protection doesn't cover an index that is removed from code
 * or destroyed with `notation destroy`. Its vectors are deleted with it.
 *
 * Follows the blueprint `cloudflare/vectorize/index` at version 1.2.1.
 */
export const VectorizeIndex = vectorizeIndexSchema.defineOperations({
  // Check for an existing index first. When the outcome of the create call is
  // unknown, such as after a timeout, deploy looks for an index with the name
  // and takes it over. Without the check, that index could be one that existed
  // before the call.
  //
  // Deploy records the create before it runs this function. If the process
  // stops between the record and the check, the next deploy can still take
  // over an index that already existed.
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
      // Throw a plain error, because deploy takes the index over after a
      // `ResourceAlreadyExistsError`. The index may belong to something that
      // notation doesn't manage.
      if (known?.kind === "already exists") {
        throw new Error(alreadyExists(params), { cause: error });
      }
      throw mapToStandardCreateError(error, { known });
    }
  },

  // Return only the key, and leave out the description and the config. Drift in
  // an immutable field plans a replace, and `rejectChange` isn't called for
  // that replace. If an index was created again outside notation with another
  // config, deploy would then delete it with its vectors.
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

  // This also guards the replace that a changed param forces, which
  // `rejectReplace` guards in other resources. `--override-loss-protection`
  // can't allow a change that `rejectReplace` refuses.
  rejectChange: (_previous, _desired, { replace, requested }) => {
    if (!replace) return undefined;
    const message =
      "Cloudflare can't change a Vectorize index, so a replace deletes it with its vectors and creates an empty one. To keep the vectors, leave the index as it is, and declare another one with a new ID and name.";
    // For a requested replace, the reconciler adds how to allow it.
    return requested
      ? message
      : `${message} To replace the index anyway, run \`notation plan\` with --replace and --override-loss-protection.`;
  },

  deriveParams: () => ({ AccountId: accountId() }),
});

export type VectorizeIndexInstance = InstanceType<typeof VectorizeIndex>;
