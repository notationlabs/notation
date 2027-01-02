// Checking level: untested
import { resource } from "@notation/resource";
import * as v from "valibot";
import { awsConfigClient } from "src/resources/config-service/client";
import {
  change,
  orMissing,
  readOrMissing,
  remove,
} from "src/resources/utils/calls";
import { mapToStandardCreateError } from "src/resources/utils/errors";
import { tagList, type Tags } from "src/resources/utils/tags";
import { readTags, setTags, takeoverRefusal } from "./shared";

export type AWSConfigStoredQueryUpdateParams = {
  Expression: string;
  Description?: string;
  Tags?: Tags;
};

export type AWSConfigStoredQueryCreateParams = {
  QueryName: string;
} & AWSConfigStoredQueryUpdateParams;

export type AWSConfigStoredQuerySchema = {
  Key: { QueryName: string };
  CreateParams: AWSConfigStoredQueryCreateParams;
  UpdateParams: AWSConfigStoredQueryUpdateParams;
  ReadResult: { QueryId?: string; QueryArn?: string };
};

const NAME = "AWSConfigStoredQuery";

const awsConfigStoredQuery = resource<AWSConfigStoredQuerySchema>({
  type: "aws/config-service/AWSConfigStoredQuery",
  provider: "@notation/aws/resources/config-service",
  deletes: false,
  // PutStoredQuery changes a query that exists, whoever made it.
  requireCreateResult: true,
  untested: true,
});

/**
 * Untested. Replacement is disabled. A saved query over the resources that AWS
 * Config records. Create fails if the name is taken. If someone else saves a
 * query with the name between the read and the create, deploy overwrites it.
 *
 * Follows the blueprint `aws/config-service/stored-query` at version 1.0.0.
 */
export const AWSConfigStoredQuery = awsConfigStoredQuery
  .defineSchema({
    /**
     * The name of the query.
     *
     * Constraint: 1 to 64 letters, digits, hyphens and underscores
     */
    QueryName: {
      propertyType: "param",
      presence: "required",
      immutable: true,
      primaryKey: true,
      value: v.pipe(
        v.string(),
        v.regex(
          /^[a-zA-Z0-9_-]{1,64}$/,
          "Expected 1 to 64 letters, digits, hyphens and underscores",
        ),
      ),
    },
    /**
     * The query, such as `SELECT resourceId WHERE resourceType = 'AWS::S3::Bucket'`.
     *
     * Constraint: 1 to 4096 characters
     */
    Expression: {
      propertyType: "param",
      presence: "required",
      value: v.pipe(v.string(), v.minLength(1), v.maxLength(4096)),
    },
    /**
     * What the query is for.
     *
     * Constraint: 0 to 256 characters
     */
    Description: {
      propertyType: "param",
      presence: "optional",
      value: v.pipe(v.string(), v.maxLength(256)),
    },
    /**
     * The tags of the query.
     *
     * Constraint: 0 to 50 entries
     *
     * Default: `{}`.
     */
    Tags: {
      propertyType: "param",
      presence: "optional",
      default: {},
      value: v.record(v.string(), v.string()),
    },
    /** The ID that AWS Config gives the query. */
    QueryId: {
      propertyType: "computed",
      presence: "optional",
      value: v.string(),
    },
    /** The ARN of the query. */
    QueryArn: {
      propertyType: "computed",
      presence: "optional",
      value: v.string(),
    },
  } as const)
  .defineOperations({
    create: async (params) => {
      const { QueryName, Expression, Description } = params;
      if (await orMissing(readQuery(QueryName))) {
        throw takeoverRefusal(NAME, QueryName);
      }
      try {
        await awsConfigClient().putStoredQuery({
          StoredQuery: { QueryName, Expression, Description },
          Tags: tagList(params.Tags, "Key", "Value"),
        });
      } catch (error) {
        throw mapToStandardCreateError(error);
      }
    },

    read: async (key, _context, params) => {
      const live = await readQuery(key.QueryName);
      return {
        ...key,
        Expression: live.Expression,
        ...(params?.Description !== undefined && {
          Description: live.Description ?? "",
        }),
        Tags: await readTags(NAME, live.QueryArn),
        QueryId: live.QueryId,
        QueryArn: live.QueryArn,
      };
    },

    update: async ({ QueryName }, patch, params) => {
      // A missing query fails here. A put would make a new one.
      const live = await readQuery(QueryName);
      if ("Expression" in patch || "Description" in patch) {
        // AWS doesn't say what an update without a description does. So this
        // sends an empty one to remove it, and sends back one that the config
        // never had.
        const Description =
          params.Description ??
          ("Description" in patch ? "" : live.Description);
        await change(() =>
          awsConfigClient().putStoredQuery({
            StoredQuery: {
              QueryName,
              Expression: params.Expression,
              Description,
            },
          }),
        );
      }
      if ("Tags" in patch) {
        await setTags(NAME, live.QueryArn, params.Tags ?? {});
      }
    },

    delete: ({ QueryName }) =>
      remove(() => awsConfigClient().deleteStoredQuery({ QueryName })),
  });

export type AWSConfigStoredQueryInstance = InstanceType<
  typeof AWSConfigStoredQuery
>;

async function readQuery(QueryName: string) {
  const { StoredQuery } = await readOrMissing(NAME, () =>
    awsConfigClient().getStoredQuery({ QueryName }),
  );
  if (!StoredQuery) throw new Error(`AWS Config returned no ${NAME}`);
  return StoredQuery;
}
