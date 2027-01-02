// Checking level: untested
import { createHash } from "node:crypto";
import { inspect } from "node:util";
import * as v from "valibot";
import { matchError } from "@notation/blueprints-core";
import type { ListApiKeysOutput } from "@notation/blueprints-aws-appsync";
import {
  isUnknownAfterApply,
  resource,
  ResourceCreationUnknownError,
  ResourceNotFoundError,
} from "@notation/resource";
import {
  orMissing,
  readOrMissing,
  removedParam,
} from "src/resources/utils/calls";
import {
  mapToStandardCreateError,
  mapToStandardError,
} from "src/resources/utils/errors";
import { AppSyncApi } from "./app-sync-api";
import { AppSyncGraphqlApi } from "./app-sync-graphql-api";
import { appSyncClient } from "./client";

const NAME = "AppSyncAccessKey";

const HOUR = 3600;

export type AppSyncAccessKeyKey = { ApiId: string; KeyHash: string };

export type AppSyncAccessKeyUpdateParams = {
  Expires: number;
  Description?: string;
};

export type AppSyncAccessKeySchema = {
  Key: AppSyncAccessKeyKey;
  CreateParams: { ApiId: string } & AppSyncAccessKeyUpdateParams;
  UpdateParams: AppSyncAccessKeyUpdateParams;
  ReadResult: {};
};

const apiKey = resource<AppSyncAccessKeySchema>({
  type: "aws/appsync/AppSyncAccessKey",
  provider: "@notation/aws/resources/appsync",
  deletes: "key, which every client that uses it needs",
  untested: true,
  readLagsCreate: true,
  // AppSync deletes the keys of an API with it.
  blocksDeleteOf: [AppSyncGraphqlApi.type, AppSyncApi.type],
});

/**
 * Untested. Replacement is disabled. A key that clients send to a GraphQL API
 * or an Event API. Another resource takes it with `key.credentials.KeyValue`.
 * Create always makes another key.
 *
 * AppSync calls the key an ID. The state has only its SHA-256 hash, by which
 * deploy finds the key again in the list of the API.
 *
 * The class isn't named `AppSyncApiKey`, because that is already the type of the
 * key of an `AppSyncApi`.
 *
 * Follows the blueprint `aws/appsync/api-key` at version 1.0.0.
 */
export const AppSyncAccessKey = apiKey
  .defineSchema({
    /** The ID of a GraphQL API or an Event API. */
    ApiId: {
      propertyType: "param",
      presence: "required",
      immutable: true,
      secondaryKey: true,
      value: v.pipe(v.string(), v.minLength(1)),
      rejectReplace: () =>
        "An API key can't move to another API. Keep the ApiId. To change it, declare another key with a new ID, move the clients to it, and then remove this one.",
    },
    /** The SHA-256 hash of the key, in hexadecimal. */
    KeyHash: {
      propertyType: "computed",
      presence: "required",
      primaryKey: true,
      value: v.string(),
    },
    /**
     * When the key expires, in seconds since 1970 and at a full hour. AppSync
     * allows at most 365 days from the deploy that sets it.
     */
    Expires: {
      propertyType: "param",
      presence: "required",
      value: v.pipe(
        v.number(),
        v.integer(),
        v.minValue(0),
        v.maxValue(
          99_999_999_999,
          "Expected seconds since 1970. This looks like milliseconds",
        ),
        // AppSync rounds down to the hour, and deploy would then always find a
        // difference.
        v.multipleOf(HOUR, "Expected a full hour, in seconds since 1970"),
      ),
    },
    Description: {
      propertyType: "param",
      presence: "optional",
      value: v.pipe(v.string(), v.minLength(1)),
    },
    /** The key, for another resource that stores it. */
    KeyValue: { propertyType: "credential", value: v.string() },
  } as const)
  .defineOperations({
    create: async ({ ApiId, Expires, Description }) => {
      let output;
      try {
        output = await appSyncClient().createApiKey({
          apiId: ApiId,
          expires: Expires,
          description: Description,
        });
      } catch (error) {
        const mapped = mapToStandardCreateError(error);
        if (!ResourceCreationUnknownError.is(mapped)) throw mapped;
        throw new ResourceCreationUnknownError(
          `${mapped.message.replace(/\.$/, "")}. AppSync may have made a key for the API ${ApiId} that Notation doesn't know. The next deploy makes another one. Delete each key of this API in AppSync that no app and no deployment uses.`,
          { cause: mapped },
        );
      }
      const KeyValue = output.apiKey?.id;
      if (!KeyValue) {
        throw new Error(
          `AppSync didn't return the new key of the API ${ApiId}. Check the keys of the API before you deploy again.`,
        );
      }
      return { KeyHash: hashOf(KeyValue), KeyValue };
    },

    // This doesn't make another key. It reads the same one.
    rotate: { KeyValue: async (key) => (await findKey(key)).id },

    read: async (key, _context, params) => {
      const live = await findKey(key);
      return {
        ApiId: key.ApiId,
        KeyHash: key.KeyHash,
        Expires: live.expires,
        // Deploy leaves a description alone that config doesn't have.
        ...(params?.Description !== undefined && {
          Description: live.description || (null as unknown as undefined),
        }),
      };
    },

    update: async (key, _patch, { Expires, Description }) => {
      const { id, description } = await findKey(key);
      try {
        await appSyncClient().updateApiKey({
          apiId: key.ApiId,
          id,
          expires: Expires,
          // AWS doesn't say whether an update without it clears it.
          description: Description ?? (description || undefined),
        });
      } catch (error) {
        throw withoutKey(error, id);
      }
    },

    delete: async (key) => {
      const live = await orMissing(findKey(key));
      if (!live) return;
      try {
        await appSyncClient().deleteApiKey({ apiId: key.ApiId, id: live.id });
      } catch (error) {
        if (matchError(error)?.kind === "not found") return;
        throw withoutKey(error, live.id);
      }
    },

    rejectChange: (previous, desired) =>
      desired &&
      !isUnknownAfterApply(desired) &&
      removedParam(previous, desired, ["Description"])
        ? "AWS doesn't say how to remove the Description of an API key. Set the text that you want instead."
        : undefined,
  });

export type AppSyncAccessKeyInstance = InstanceType<typeof AppSyncAccessKey>;

const hashOf = (key: string) => createHash("sha256").update(key).digest("hex");

/** AppSync has no call that reads one key, so this goes through those of the API. */
async function findKey({ ApiId, KeyHash }: AppSyncAccessKeyKey) {
  const tokens = new Set<string>();
  let nextToken: string | undefined;
  do {
    const page: ListApiKeysOutput = await readOrMissing(NAME, () =>
      appSyncClient().listApiKeys({ apiId: ApiId, nextToken }),
    );
    for (const entry of page.apiKeys ?? []) {
      if (entry.id && hashOf(entry.id) === KeyHash) {
        return { ...entry, id: entry.id };
      }
    }
    nextToken = page.nextToken || undefined;
    if (nextToken && tokens.has(nextToken)) {
      throw new Error("AppSync returned the same page of API keys again");
    }
    if (nextToken) tokens.add(nextToken);
  } while (nextToken);
  throw new ResourceNotFoundError(`${NAME} was not found`);
}

/**
 * Returns the error to throw for a call that sent the key. AppSync can repeat
 * the key in its message, which deploy prints.
 */
function withoutKey(error: unknown, key: string): unknown {
  const known = matchError(error);
  const leaks = inspect(error, { depth: 10 }).includes(key);
  const safe = leaks
    ? new Error(
        (error instanceof Error ? error.message : String(error)).replaceAll(
          key,
          "(the key)",
        ),
      )
    : error;
  return mapToStandardError(safe, { known });
}
