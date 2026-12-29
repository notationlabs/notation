import * as v from "valibot";
import {
  resource,
  ResourceCreationUnknownError,
  ResourceDeletionRefusedError,
  ResourceNotFoundError,
} from "@notation/resource";
import { errorMetadata, matchError } from "@notation/blueprints-core";
import {
  values,
  type StreamJurisdiction,
} from "@notation/blueprints-cloudflare/pipelines/stream";
import { accountId } from "src/api/client";
import { mapToStandardCreateError, mapToStandardError } from "src/api/errors";
import { pipelines } from "src/api/pipelines";
import { findCreated } from "src/resources/find-created";
import { streamSchema, type StreamSchema } from "./stream-schema";

type PipelinesStreamKey = { AccountId: string; StreamId: string };

type PipelinesStreamUpdateParams = {
  HttpEnabled?: boolean;
  HttpAuthentication?: boolean;
  CorsOrigins?: string[];
  WorkerBindingEnabled?: boolean;
};

type PipelinesStreamCreateParams = PipelinesStreamUpdateParams & {
  AccountId: string;
  StreamName: string;
  Jurisdiction?: StreamJurisdiction;
  Schema?: StreamSchema;
};

export type PipelinesStreamSchema = {
  Key: PipelinesStreamKey;
  CreateParams: PipelinesStreamCreateParams;
  UpdateParams: PipelinesStreamUpdateParams;
  ReadResult: {
    /**
     * The URL that receives events over HTTP. A stream with `HttpEnabled` set
     * to `false` has none.
     */
    Endpoint?: string;
  };
};

const pipelinesStream = resource<PipelinesStreamSchema>({
  type: "cloudflare/pipelines/PipelinesStream",
  provider: "@notation/cloudflare/resources",
  deletes: "buffered events",
});

const pipelinesStreamSchema = pipelinesStream.defineSchema({
  AccountId: {
    propertyType: "param",
    presence: "required",
    immutable: true,
    secondaryKey: true,
    rejectReplace: (previous, desired) =>
      `CLOUDFLARE_ACCOUNT_ID is ${desired}, but this stream was created in the account ${previous}. A stream can't move to another account, and replacing it would delete its buffered events. Set CLOUDFLARE_ACCOUNT_ID back to ${previous}. To deploy to the other account, first run \`notation destroy\` with the old account, or deploy to another stage.`,
    value: v.string(),
  },
  StreamId: {
    propertyType: "computed",
    presence: "required",
    primaryKey: true,
    value: v.string(),
  },
  Endpoint: {
    propertyType: "computed",
    presence: "optional",
    value: v.string(),
  },
  /**
   * The stream's name: 1 to 128 letters, digits and underscores. The SQL of a
   * pipeline refers to the stream by this name. It must be unique in the
   * account, and names that differ only by case count as the same name.
   */
  StreamName: {
    propertyType: "param",
    presence: "required",
    immutable: true,
    value: v.pipe(
      v.string(),
      v.regex(
        /^[a-zA-Z0-9_]{1,128}$/,
        "A stream name must be 1 to 128 letters, digits and underscores.",
      ),
    ),
  },
  /** Cloudflare refuses `fedramp` for an account that can't use it. */
  Jurisdiction: {
    propertyType: "param",
    presence: "optional",
    immutable: true,
    default: "default",
    value: v.picklist(values.jurisdiction),
  },
  /**
   * The columns of the stream. A stream without a schema has one required JSON
   * column, `value`, so each event must have the form `{ "value": ... }`.
   *
   * Cloudflare accepts an event that doesn't match the schema, and drops it
   * later.
   */
  Schema: {
    propertyType: "param",
    presence: "optional",
    immutable: true,
    default: { fields: [{ name: "value", type: "json", required: true }] },
    value: streamSchema,
  },
  /** Whether the stream receives events over HTTP, at its `Endpoint`. */
  HttpEnabled: {
    propertyType: "param",
    presence: "optional",
    default: true,
    value: v.boolean(),
  },
  /**
   * Whether a request to the endpoint needs an API token with the Pipelines
   * Send permission. Without it, anyone who knows the URL can send events.
   */
  HttpAuthentication: {
    propertyType: "param",
    presence: "optional",
    default: false,
    value: v.boolean(),
  },
  /**
   * The origins that browsers may send events from, at most 5 of them. Each is
   * `*`, or a URL without a path, such as `https://example.com`.
   */
  CorsOrigins: {
    propertyType: "param",
    presence: "optional",
    default: [],
    value: v.pipe(
      v.array(
        v.pipe(
          v.string(),
          v.regex(
            /^(?:\*|https?:\/\/[^/]+)$/i,
            "A CORS origin must be *, or an http or https URL without a path or a trailing slash, such as https://example.com.",
          ),
        ),
      ),
      v.maxLength(5, "A stream can have at most 5 CORS origins."),
    ),
  },
  /** Whether Workers can send events through a binding. */
  WorkerBindingEnabled: {
    propertyType: "param",
    presence: "optional",
    default: true,
    value: v.boolean(),
  },
} as const);

const keyRequest = (key: PipelinesStreamKey) => ({
  account_id: key.AccountId,
  stream_id: key.StreamId,
});

// Cloudflare replaces the whole `http` object, so a request without `cors`
// removes the origins.
const settingsRequest = (params: PipelinesStreamUpdateParams) => ({
  http: {
    enabled: params.HttpEnabled ?? true,
    authentication: params.HttpAuthentication ?? false,
    ...(params.CorsOrigins?.length && {
      cors: { origins: params.CorsOrigins },
    }),
  },
  worker_binding: { enabled: params.WorkerBindingEnabled ?? true },
});

const LIST_PAGE_SIZE = 100;

/**
 * Returns the stream whose name is `name` in any case, because the account
 * can't have two such streams, or `undefined`.
 */
async function findByName(account: string, name: string) {
  for (let page = 1; ; page++) {
    let streams;
    try {
      // The filter also matches longer names.
      ({ result: streams } = await pipelines.listStreams({
        account_id: account,
        name,
        page,
        per_page: LIST_PAGE_SIZE,
      }));
    } catch (error) {
      throw mapToStandardError(error);
    }
    const found = streams.find(
      (stream) => stream.name.toLowerCase() === name.toLowerCase(),
    );
    if (found || streams.length < LIST_PAGE_SIZE) return found;
  }
}

const nameTakenMessage = (account: string, name: string) =>
  `The Cloudflare account ${account} already has a stream named ${name}, or one whose name differs only by case. Give this stream another name, or delete the other stream if you no longer need it. If a previous deploy failed partway, the stream may be the one it made, so check it before you delete it.`;

/**
 * A stream of Cloudflare Pipelines, which receives events over HTTP or from a
 * Worker, and buffers them for pipelines to read. Create fails when the
 * account has a stream with the name. Deploy doesn't take over an existing
 * stream, because a later destroy would then delete it.
 *
 * Cloudflare can't change a stream's name, jurisdiction or schema, so such a
 * change needs a replace, which deletes the stream with the events that no
 * pipeline has processed. The new stream has another ID and endpoint. Plan and
 * deploy refuse a replace unless both `--replace` and
 * `--override-loss-protection` name the stream. Cloudflare refuses to delete a
 * stream that a pipeline uses.
 *
 * Follows the blueprint `cloudflare/pipelines/stream` at version 1.1.0.
 */
export const PipelinesStream = pipelinesStreamSchema.defineOperations({
  // There is no `find`, because deploy takes over whatever `find` returns, even
  // a stream that it didn't create. Instead, `create` looks for the name itself
  // when the outcome of its call is unknown. No stream had the name just before
  // the call, so it treats one that it finds afterwards as its own. This is
  // wrong only if something else created the name in between.
  create: async (params) => {
    const { AccountId, StreamName } = params;
    if (await findByName(AccountId, StreamName)) {
      throw new Error(nameTakenMessage(AccountId, StreamName));
    }
    try {
      const { id } = await pipelines.createStream({
        account_id: AccountId,
        name: StreamName,
        jurisdiction: params.Jurisdiction,
        schema: params.Schema,
        ...settingsRequest(params),
      });
      return { StreamId: id };
    } catch (error) {
      const known = matchError(error, pipelines.createStream);
      // A plain error, so that deploy doesn't take the stream over. The stream
      // may belong to something that notation doesn't manage.
      if (known?.kind === "already exists") {
        throw new Error(nameTakenMessage(AccountId, StreamName), {
          cause: error,
        });
      }
      const mapped = mapToStandardCreateError(error, { known });
      if (!ResourceCreationUnknownError.is(mapped)) throw mapped;
      const created = await findCreated(() =>
        findByName(AccountId, StreamName),
      );
      if (created) return { StreamId: created.id };
      if (errorMetadata(error)?.status !== 500) throw mapped;
      throw new ResourceCreationUnknownError(
        `${mapped.message}. Cloudflare gives this answer to every create of a stream whose name a sink has. If the account has a sink named ${StreamName}, give this stream another name.`,
        { cause: error },
      );
    }
  },

  // The read leaves out the name, the jurisdiction and the schema. They are
  // immutable, and a difference between the read and the config would plan a
  // replace without calling `rejectChange`. Cloudflare can't change them, so
  // there is no drift to find.
  read: async (key) => {
    try {
      const { endpoint, http, worker_binding } = await pipelines.getStream(
        keyRequest(key),
      );
      return {
        AccountId: key.AccountId,
        StreamId: key.StreamId,
        Endpoint: endpoint,
        HttpEnabled: http.enabled,
        HttpAuthentication: http.authentication,
        CorsOrigins: http.cors.origins ?? [],
        WorkerBindingEnabled: worker_binding.enabled,
      };
    } catch (error) {
      const known = matchError(error, pipelines.getStream);
      if (known?.kind !== "not found") {
        throw mapToStandardError(error, { known });
      }
    }
    throw new ResourceNotFoundError("Stream was not found");
  },

  // One request changes all the settings. When two updates of a stream
  // overlap, Cloudflare can lose the change of one of them.
  update: async (key, _patch, params) => {
    try {
      await pipelines.updateStream({
        ...keyRequest(key),
        ...settingsRequest(params),
      });
    } catch (error) {
      throw mapToStandardError(error);
    }
  },

  // Cloudflare answers the delete of a stream that doesn't exist with success.
  delete: async (key) => {
    try {
      await pipelines.deleteStream(keyRequest(key));
    } catch (error) {
      const known = matchError(error, pipelines.deleteStream);
      if (known?.kind === "refused") {
        throw new ResourceDeletionRefusedError(
          `${(error as Error).message}. A pipeline reads from the stream ${key.StreamId}. Delete the pipeline, then try again.`,
          { cause: error },
        );
      }
      throw mapToStandardError(error, { known });
    }
  },

  // This also guards the replace that a changed param forces, which
  // `rejectReplace` guards in other resources. `--override-loss-protection`
  // can't allow a change that `rejectReplace` refuses.
  rejectChange: (_previous, _desired, { replace, requested }) => {
    if (!replace) return undefined;
    const message =
      "Cloudflare can't change the name, jurisdiction or schema of a stream, so a replace deletes the stream with its buffered events, and creates another one with a new ID and endpoint. To keep the stream, leave it as it is, and declare another one with a new ID and name.";
    // For a requested replace, the reconciler adds how to allow it.
    return requested
      ? message
      : `${message} To replace the stream anyway, run \`notation plan\` with --replace and --override-loss-protection.`;
  },

  deriveParams: ({ config }) => {
    if (config.HttpEnabled === false) {
      if (config.WorkerBindingEnabled === false) {
        throw new Error(
          "HttpEnabled and WorkerBindingEnabled are both false. A stream needs at least one of them to receive events.",
        );
      }
      // While HTTP is disabled, Cloudflare returns `false` and no origins,
      // whatever it was sent. The read would then differ from the config, and
      // each deploy would send an update.
      if (config.HttpAuthentication === true || config.CorsOrigins?.length) {
        throw new Error(
          "HttpAuthentication and CorsOrigins need HttpEnabled. Cloudflare accepts them for a stream whose HTTP endpoint is disabled, but reports them as unset. Remove them, or set HttpEnabled to true.",
        );
      }
    }
    return { AccountId: accountId() };
  },
});

export type PipelinesStreamInstance = InstanceType<typeof PipelinesStream>;
