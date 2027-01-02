// Checking level: standard
import * as v from "valibot";
import { resource, ResourceNotFoundError } from "@notation/resource";
import { change, orMissing, readOrMissing } from "src/resources/utils/calls";
import { checkCreated, createdKey } from "src/resources/utils/finish-create";
import { finishLongCreate } from "src/resources/utils/finish-long-create";
import { keepContext, waiting } from "src/resources/utils/wait";
import { AppSyncGraphqlApi } from "./app-sync-graphql-api";
import { appSyncClient } from "./client";
import { detailsOf, sendCreate, waitAtFirst, type Context } from "./shared";

const NAME = "AppSyncGraphqlSchema";

/** AppSync takes a schema of at most 1 MB. */
const MAX_BYTES = 1024 * 1024;

const bytes = (text: string) => new TextEncoder().encode(text);

export type AppSyncGraphqlSchemaKey = { ApiId: string };

export type AppSyncGraphqlSchemaUpdateParams = {
  Definition: string;
  OverwriteExisting?: boolean;
};

export type AppSyncGraphqlSchemaSchema = {
  Key: AppSyncGraphqlSchemaKey;
  CreateParams: AppSyncGraphqlSchemaKey & AppSyncGraphqlSchemaUpdateParams;
  UpdateParams: AppSyncGraphqlSchemaUpdateParams;
  ReadResult: {};
};

const graphqlSchema = resource<AppSyncGraphqlSchemaSchema>({
  type: "aws/appsync/AppSyncGraphqlSchema",
  provider: "@notation/aws/resources/appsync",
  // AppSync has no call that deletes a schema.
  deletes: false,
  requireCreateResult: true,
  // AppSync deletes the schema with the API.
  blocksDeleteOf: [AppSyncGraphqlApi.type],
});

/**
 * The schema of a GraphQL API. Create fails if the API already has a schema,
 * unless `OverwriteExisting` is `true`. Deploy can't see a change that someone
 * makes to the schema outside Notation.
 *
 * AppSync can't delete a schema. After a delete, the API keeps it.
 *
 * Follows the blueprint `aws/appsync/graphql-schema` at version 1.0.0.
 */
export const AppSyncGraphqlSchema = graphqlSchema
  .defineSchema({
    /** The ID of a GraphQL API. A merged API takes its schema from its sources. */
    ApiId: {
      propertyType: "param",
      presence: "required",
      immutable: true,
      primaryKey: true,
      value: v.pipe(v.string(), v.minLength(1)),
    },
    /** The whole schema, in the GraphQL schema definition language. */
    Definition: {
      propertyType: "param",
      presence: "required",
      value: v.pipe(
        v.string(),
        v.regex(/\S/, "Expected a schema"),
        v.check(
          (text) => bytes(text).length <= MAX_BYTES,
          "Expected a schema of at most 1 MB",
        ),
      ),
    },
    /** Lets the create replace a schema that the API already has. */
    OverwriteExisting: {
      propertyType: "param",
      presence: "optional",
      default: false,
      value: v.boolean(),
    },
  } as const)
  .defineOperations({
    create: ({ ApiId, Definition, OverwriteExisting }, context) =>
      keepContext(context, async () => {
        if (createdKey(context) === undefined) {
          // A plain error, because deploy takes over a resource that is
          // reported as existing.
          if (
            !context?.free &&
            !OverwriteExisting &&
            (await hasSchema(ApiId))
          ) {
            throw new Error(
              `The AppSync API ${ApiId} already has a schema, or someone has sent one that AppSync refused. Deploy would replace all of it. If you want that, set OverwriteExisting to true.`,
            );
          }
          await sendCreate(`the schema of the API ${ApiId}`, context, () =>
            submit(ApiId, Definition),
          );
        }
        await finishLongCreate(NAME, ApiId, context, async (current) => {
          waitAtFirst(`AppSync to process the schema of ${ApiId}`, current);
          await finished(ApiId, current);
        });
      }),

    read: async ({ ApiId }, context) => {
      checkCreated(NAME, ApiId);
      const { status } = await readStatus(ApiId);
      if (!status || status === "NOT_APPLICABLE") {
        throw new ResourceNotFoundError(`${NAME} was not found`);
      }
      if (status === "PROCESSING" || status === "DELETING") {
        throw waiting(`AppSync to process the schema of ${ApiId}`, context);
      }
      return {
        ApiId,
        // AppSync returns a schema in another form than it takes one, so this
        // doesn't compare them. If AppSync refused the last one, this text makes
        // deploy send the schema again.
        ...(status === "FAILED" && { Definition: REFUSED }),
      };
    },

    update: ({ ApiId }, patch, { Definition }, _state, context) =>
      keepContext(context, async () => {
        if (!("Definition" in patch)) return;
        if (context?.submitted) return finished(ApiId, context);
        await change(() => submit(ApiId, Definition));
        throw waiting(`AppSync to process the schema of ${ApiId}`, context, {
          submitted: true,
        });
      }),

    delete: async () => {},

    // With another ApiId, the old API keeps its schema, so nothing is lost.
    rejectChange: (previous, desired, { replace }) =>
      replace && desired?.ApiId === previous.ApiId
        ? "AppSync can't delete a schema, so a replacement would find the old one in the way. Change the Definition instead, which replaces the whole schema."
        : undefined,
  });

export type AppSyncGraphqlSchemaInstance = InstanceType<
  typeof AppSyncGraphqlSchema
>;

const REFUSED = "# AppSync refused the last schema that it got";

const submit = (apiId: string, definition: string) =>
  appSyncClient().startSchemaCreation({
    apiId,
    definition: bytes(definition),
  });

const readStatus = (apiId: string) =>
  readOrMissing(NAME, () => appSyncClient().getSchemaCreationStatus({ apiId }));

async function hasSchema(apiId: string): Promise<boolean> {
  const live = await orMissing(readStatus(apiId));
  return Boolean(live?.status) && live?.status !== "NOT_APPLICABLE";
}

/** Waits for the schema that deploy has sent, and throws if it has failed. */
async function finished(apiId: string, context: Context): Promise<void> {
  const { status, details } = await readStatus(apiId);
  if (status === "SUCCESS" || status === "ACTIVE") return;
  if (status === "FAILED") {
    throw new Error(
      `AppSync refused the schema of the API ${apiId}${detailsOf(details)}`,
    );
  }
  throw waiting(`AppSync to process the schema of ${apiId}`, context);
}
