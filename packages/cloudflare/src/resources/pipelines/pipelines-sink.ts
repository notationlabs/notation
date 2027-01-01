// Checking level: untested

import { createHash } from "node:crypto";
import * as v from "valibot";
import {
  resource,
  ResourceCreationUnknownError,
  ResourceDeletionRefusedError,
  ResourceNotFoundError,
  ResourceOperationPendingError,
} from "@notation/resource";
import { errorMetadata, matchError } from "@notation/blueprints-core";
import { values } from "@notation/blueprints-cloudflare/pipelines/sink";
import { accountId } from "src/api/client";
import { mapToStandardCreateError, mapToStandardError } from "src/api/errors";
import { pipelines } from "src/api/pipelines";
import { findCreated } from "src/resources/find-created";
import { streamSchema, type StreamSchema } from "./stream-schema";

// State is JSON, which drops a property that is set to `undefined`, so each
// deploy would see a changed config. `exactOptional` refuses such a property.
const optional = v.exactOptional;

const fileNamingSchema = v.strictObject({
  prefix: optional(v.string()),
  /** Replaces the file extension, such as `parquet`, without a dot. */
  suffix: optional(v.string()),
  strategy: optional(v.picklist(values["config.file_naming.strategy"])),
});

const rollingPolicySchema = v.strictObject({
  /** The longest time in seconds before the sink starts a new file. */
  interval_seconds: optional(v.pipe(v.number(), v.integer(), v.minValue(10))),
  /** The time in seconds without events after which it starts a new file. */
  inactivity_seconds: optional(v.pipe(v.number(), v.integer(), v.minValue(10))),
  /** The size in bytes at which it starts a new file. */
  file_size_bytes: optional(
    v.pipe(v.number(), v.integer(), v.minValue(5_242_880)),
  ),
});

const formatSchema = v.variant("type", [
  v.strictObject({
    type: v.literal("json"),
    compression: optional(v.picklist(["uncompressed", "gzip"])),
    decimal_encoding: optional(v.picklist(values["format.decimal_encoding"])),
    timestamp_format: optional(v.picklist(values["format.timestamp_format"])),
    unstructured: optional(v.boolean()),
  }),
  v.strictObject({
    type: v.literal("parquet"),
    compression: optional(v.picklist(values["format.compression"])),
    row_group_bytes: optional(
      v.pipe(v.number(), v.integer(), v.minValue(1), v.maxValue(1_073_741_824)),
    ),
  }),
]);

export type PipelinesSinkFileNaming = v.InferOutput<typeof fileNamingSchema>;
export type PipelinesSinkRollingPolicy = v.InferOutput<
  typeof rollingPolicySchema
>;
export type PipelinesSinkFormat = v.InferOutput<typeof formatSchema>;

// The legacy type `r2_data_catalog` is left out. `basin_catalog` is for new
// sinks.
const sinkTypes = ["r2", "basin_catalog"] as const;
const jurisdictions = ["default", "eu", "us", "fedramp"] as const;

type PipelinesSinkKey = { AccountId: string; SinkId: string };

type PipelinesSinkUpdateParams = {
  RollingPolicy?: PipelinesSinkRollingPolicy;
  Token: string;
  TokenId?: string;
};

type PipelinesSinkCreateParams = PipelinesSinkUpdateParams & {
  AccountId: string;
  SinkName: string;
  Type: (typeof sinkTypes)[number];
  BucketName: string;
  Jurisdiction?: (typeof jurisdictions)[number];
  Path?: string;
  TimePattern?: string;
  FileNaming?: PipelinesSinkFileNaming;
  Namespace?: string;
  TableName?: string;
  Format?: PipelinesSinkFormat;
  Schema?: StreamSchema;
};

export type PipelinesSinkSchema = {
  Key: PipelinesSinkKey;
  CreateParams: PipelinesSinkCreateParams;
  UpdateParams: PipelinesSinkUpdateParams;
  ReadResult: {};
};

const pipelinesSink = resource<PipelinesSinkSchema>({
  type: "cloudflare/pipelines/PipelinesSink",
  provider: "@notation/cloudflare/resources",
  // The files and the table that a sink wrote stay in the bucket.
  deletes: false,
  untested: true,
});

const pipelinesSinkSchema = pipelinesSink.defineSchema({
  AccountId: {
    propertyType: "param",
    presence: "required",
    immutable: true,
    secondaryKey: true,
    rejectReplace: (previous, desired) =>
      `CLOUDFLARE_ACCOUNT_ID is ${desired}, but this sink was created in the account ${previous}. A sink can't move to another account. Set CLOUDFLARE_ACCOUNT_ID back to ${previous}, or deploy to another stage.`,
    value: v.string(),
  },
  SinkId: {
    propertyType: "computed",
    presence: "required",
    primaryKey: true,
    value: v.string(),
  },
  /**
   * The sink's name: 1 to 128 letters, digits and underscores. The SQL of a
   * pipeline refers to the sink by this name. Sinks and streams of an account
   * can't share a name, and names that differ only by case count as the same.
   */
  SinkName: {
    propertyType: "param",
    presence: "required",
    immutable: true,
    value: v.pipe(
      v.string(),
      v.regex(
        /^[a-zA-Z0-9_]{1,128}$/,
        "A sink name must be 1 to 128 letters, digits and underscores.",
      ),
    ),
  },
  /** `r2` writes files. `basin_catalog` writes an Iceberg table. */
  Type: {
    propertyType: "param",
    presence: "required",
    immutable: true,
    value: v.picklist(sinkTypes),
  },
  /** The bucket. For `basin_catalog`, its catalog must be enabled. */
  BucketName: {
    propertyType: "param",
    presence: "required",
    immutable: true,
    value: v.string(),
  },
  /** The jurisdiction of the bucket. */
  Jurisdiction: {
    propertyType: "param",
    presence: "optional",
    immutable: true,
    default: "default",
    value: v.picklist(jurisdictions),
  },
  /**
   * The value of the Cloudflare API token that the sink writes with. An `r2`
   * sink needs write permission for R2 storage, and a `basin_catalog` sink for
   * R2 storage and Basin Catalog.
   */
  Token: {
    propertyType: "param",
    presence: "required",
    sensitive: true,
    value: v.pipe(v.string(), v.nonEmpty("The API token can't be empty.")),
  },
  /** The ID of the API token. Only for `r2`, which requires it. */
  TokenId: {
    propertyType: "param",
    presence: "optional",
    value: v.pipe(v.string(), v.nonEmpty("The token's ID can't be empty.")),
  },
  /** Only for `r2`: the directory in the bucket to write files under. */
  Path: {
    propertyType: "param",
    presence: "optional",
    immutable: true,
    value: v.string(),
  },
  /**
   * Only for `r2`: a strftime pattern for the directory of each file, such as
   * `year=%Y/month=%m/day=%d`.
   */
  TimePattern: {
    propertyType: "param",
    presence: "optional",
    immutable: true,
    value: v.string(),
  },
  /** Only for `r2`. */
  FileNaming: {
    propertyType: "param",
    presence: "optional",
    immutable: true,
    value: fileNamingSchema,
  },
  /** Only for `basin_catalog`: the Iceberg namespace of the table. */
  Namespace: {
    propertyType: "param",
    presence: "optional",
    immutable: true,
    value: v.string(),
  },
  /** Only for `basin_catalog`, which requires it. The table can't exist yet. */
  TableName: {
    propertyType: "param",
    presence: "optional",
    immutable: true,
    value: v.string(),
  },
  /** When the sink closes a file and starts a new one. */
  RollingPolicy: {
    propertyType: "param",
    presence: "optional",
    default: {},
    value: rollingPolicySchema,
  },
  /** Defaults to JSON for `r2`. A `basin_catalog` sink writes only Parquet. */
  Format: {
    propertyType: "param",
    presence: "optional",
    immutable: true,
    value: formatSchema,
  },
  /** The columns of the events, in the same form as a stream's. */
  Schema: {
    propertyType: "param",
    presence: "optional",
    immutable: true,
    value: streamSchema,
  },
} as const);

const keyRequest = (key: PipelinesSinkKey) => ({
  account_id: key.AccountId,
  sink_id: key.SinkId,
});

/**
 * The credentials in the form that the type of sink takes. R2 accepts the ID of
 * an API token as an S3 access key ID, and the SHA-256 of its value as the
 * secret. Only an `r2` sink has a `TokenId`.
 */
const credentialsRequest = ({ Token, TokenId }: PipelinesSinkUpdateParams) =>
  TokenId === undefined
    ? { token: Token }
    : {
        credentials: {
          access_key_id: TokenId,
          secret_access_key: createHash("sha256").update(Token).digest("hex"),
        },
      };

const LIST_PAGE_SIZE = 100;

/** Returns the sink whose name is `name` in any case, or `undefined`. */
async function findByName(account: string, name: string) {
  for (let page = 1; ; page++) {
    let sinks;
    try {
      // The filter also matches longer names.
      ({ result: sinks } = await pipelines.listSinks({
        account_id: account,
        name,
        page,
        per_page: LIST_PAGE_SIZE,
      }));
    } catch (error) {
      throw mapToStandardError(error);
    }
    const found = sinks.find(
      (sink) => sink.name.toLowerCase() === name.toLowerCase(),
    );
    if (found || sinks.length < LIST_PAGE_SIZE) return found;
  }
}

const nameTakenMessage = (account: string, name: string) =>
  `The Cloudflare account ${account} already has a sink named ${name}, or one whose name differs only by case. Give this sink another name, or delete the other sink if you no longer need it. If a previous deploy failed partway, the sink may be the one it made, so check it before you delete it.`;

// A new token can take up to a minute to have its permissions, by the
// blueprint `cloudflare/r2/bucket`. With the reconciler's default of 30
// attempts, deploy waits for about a minute and a half.
const TOKEN_LAG_RETRY_MS = 3_000;

/**
 * Returns a pending error when Cloudflare refused the sink's token, or
 * `undefined` for another error. A refused call changes nothing, so the error
 * has no callback context and the next attempt makes the call again.
 */
function tokenLagError(
  error: unknown,
): ResourceOperationPendingError | undefined {
  const refused =
    error instanceof Error &&
    /could not authenticate against the (bucket|catalog)|credentials do not have write access|token is not authorized/.test(
      error.message,
    );
  return refused
    ? new ResourceOperationPendingError(
        `${error.message}. Cloudflare refused the sink's Token, which it can do for up to a minute after the token was created or changed.`,
        {
          retryAfterMs: TOKEN_LAG_RETRY_MS,
          advice:
            "Check that the bucket exists, and that the token can write to it.",
          cause: error,
        },
      )
    : undefined;
}

/** The params that only one type of sink takes. */
const paramsOfType = {
  r2: ["TokenId", "Path", "TimePattern", "FileNaming"],
  basin_catalog: ["Namespace", "TableName"],
} as const;

/**
 * Whether the config sets a param. A value that plan doesn't know yet has a
 * getter that throws, so this doesn't read the value.
 */
function isSet(config: object, name: string): boolean {
  const property = Object.getOwnPropertyDescriptor(config, name);
  return Boolean(property?.get ?? property?.value !== undefined);
}

/**
 * Untested. Replacement is disabled. A sink of Cloudflare Pipelines: the files
 * in an R2 bucket, or the Iceberg table in Basin Catalog, that a pipeline writes
 * to. Create fails when the account has a sink with the name.
 *
 * Deploy changes the token and the rolling policy in place. Every other change
 * needs a new sink. The written data stays in the bucket when the sink is
 * deleted.
 *
 * Follows the blueprint `cloudflare/pipelines/sink` at version 1.0.0.
 */
export const PipelinesSink = pipelinesSinkSchema.defineOperations({
  // There is no `find`, because deploy takes over whatever `find` returns. As
  // for a stream, `create` looks for the name itself when the outcome of its
  // call is unknown. No sink had the name just before the call.
  create: async (params) => {
    const { AccountId, SinkName } = params;
    if (await findByName(AccountId, SinkName)) {
      throw new Error(nameTakenMessage(AccountId, SinkName));
    }
    try {
      const { id } = await pipelines.createSink({
        account_id: AccountId,
        name: SinkName,
        type: params.Type,
        config: {
          bucket: params.BucketName,
          // Cloudflare refuses `default` for an `r2` sink.
          ...(params.Jurisdiction !== "default" && {
            jurisdiction: params.Jurisdiction,
          }),
          path: params.Path,
          ...(params.TimePattern !== undefined && {
            partitioning: { time_pattern: params.TimePattern },
          }),
          file_naming: params.FileNaming,
          namespace: params.Namespace,
          table_name: params.TableName,
          rolling_policy: params.RollingPolicy,
          ...credentialsRequest(params),
        },
        format: params.Format,
        schema: params.Schema,
      });
      return { SinkId: id };
    } catch (error) {
      const known = matchError(error, pipelines.createSink);
      // A plain error, so that deploy doesn't take the sink over.
      if (known?.kind === "already exists") {
        throw new Error(nameTakenMessage(AccountId, SinkName), {
          cause: error,
        });
      }
      const mapped =
        tokenLagError(error) ?? mapToStandardCreateError(error, { known });
      if (!ResourceCreationUnknownError.is(mapped)) throw mapped;
      const created = await findCreated(() => findByName(AccountId, SinkName));
      if (created) return { SinkId: created.id };
      if (errorMetadata(error)?.status !== 500) throw mapped;
      throw new ResourceCreationUnknownError(
        `${mapped.message}. Cloudflare gives this answer to every create of a sink whose name a stream has. If the account has a stream named ${SinkName}, give this sink another name.`,
        { cause: error },
      );
    }
  },

  // The read leaves out the params that Cloudflare can't change, because a
  // difference would plan a replace, and the token, which it never returns.
  read: async (key) => {
    try {
      const { config } = await pipelines.getSink(keyRequest(key));
      return {
        ...key,
        // Cloudflare returns `null` for a setting that an update cleared.
        RollingPolicy: Object.fromEntries(
          Object.entries(config.rolling_policy ?? {}).filter(
            ([, value]) => value !== null,
          ),
        ),
      };
    } catch (error) {
      const known = matchError(error, pipelines.getSink);
      if (known?.kind !== "not found") {
        throw mapToStandardError(error, { known });
      }
    }
    throw new ResourceNotFoundError("Sink was not found");
  },

  update: async (key, patch, params) => {
    const changesToken =
      patch.Token !== undefined || patch.TokenId !== undefined;
    // `Token` is undefined when it is a credential that the sink already has.
    if (changesToken && params.Token === undefined) {
      throw new Error(
        "TokenId changed, but Token is still the value of the same API token. Set both from the same token.",
      );
    }
    const policy = params.RollingPolicy ?? {};
    try {
      await pipelines.updateSink({
        ...keyRequest(key),
        config: {
          // Cloudflare keeps a setting that the request leaves out, and clears
          // one that is `null`.
          rolling_policy: {
            interval_seconds: policy.interval_seconds ?? null,
            inactivity_seconds: policy.inactivity_seconds ?? null,
            file_size_bytes: policy.file_size_bytes ?? null,
          },
          ...(changesToken && credentialsRequest(params)),
        },
      });
    } catch (error) {
      throw tokenLagError(error) ?? mapToStandardError(error);
    }
  },

  // Cloudflare answers the delete of a sink that doesn't exist with success.
  delete: async (key) => {
    try {
      await pipelines.deleteSink(keyRequest(key));
    } catch (error) {
      const known = matchError(error, pipelines.deleteSink);
      if (known?.kind === "refused") {
        throw new ResourceDeletionRefusedError(
          `${(error as Error).message}. A pipeline writes to the sink ${key.SinkId}. Delete the pipeline, then try again.`,
          { cause: error },
        );
      }
      throw mapToStandardError(error, { known });
    }
  },

  deriveParams: ({ config }) => {
    const type = config.Type!;
    const other = type === "r2" ? "basin_catalog" : "r2";
    const wrong = paramsOfType[other].find((name) => isSet(config, name));
    if (wrong) {
      throw new Error(
        `${wrong} is only for a sink with the Type ${other}. Remove it, or change the Type.`,
      );
    }
    const required = type === "r2" ? "TokenId" : "TableName";
    if (!isSet(config, required)) {
      throw new Error(`A sink with the Type ${type} needs ${required}.`);
    }
    const derived = {
      AccountId: accountId(),
      Format: config.Format ?? { type: type === "r2" ? "json" : "parquet" },
    };
    // The cast keeps `Format` in the config.
    return derived as { AccountId: string };
  },
});

export type PipelinesSinkInstance = InstanceType<typeof PipelinesSink>;
