// Checking level: untested
import { randomUUID } from "node:crypto";
import * as v from "valibot";
import { resource, ResourceNotFoundError } from "@notation/resource";
import { matchError } from "@notation/blueprints-core";
import type {
  DescribeQueryDefinitionsOutput,
  PutQueryDefinitionInput,
} from "@notation/blueprints-aws-cloudwatch-logs";
import { values } from "@notation/blueprints-aws-cloudwatch-logs/query-definition";
import { cloudWatchLogsClient } from "src/resources/utils/aws-clients";
import {
  mapToStandardCreateError,
  mapToStandardError,
} from "src/resources/utils/errors";
import { observedSettings, settingsToSend } from "src/resources/utils/settings";

const parameters = v.pipe(
  v.array(
    v.strictObject({
      name: v.pipe(
        v.string(),
        v.regex(
          /^[a-zA-Z_][a-zA-Z0-9_]{0,127}$/,
          "Expected up to 128 letters, digits and _ that don't start with a digit",
        ),
      ),
      defaultValue: v.optional(v.pipe(v.string(), v.maxLength(1_024))),
      description: v.optional(v.pipe(v.string(), v.maxLength(512))),
    }),
  ),
  v.maxLength(20),
);

export type CloudWatchLogsQueryDefinitionKey = { QueryDefinitionId: string };

export type CloudWatchLogsQueryDefinitionCreateParams = {
  Name: string;
  QueryString: string;
  QueryLanguage?: (typeof values.queryLanguage)[number];
  LogGroupNames?: string[];
  Parameters?: v.InferOutput<typeof parameters>;
};

export type CloudWatchLogsQueryDefinitionSchema = {
  Key: CloudWatchLogsQueryDefinitionKey;
  CreateParams: CloudWatchLogsQueryDefinitionCreateParams;
  UpdateParams: CloudWatchLogsQueryDefinitionCreateParams;
  ReadResult: {};
};

const cloudWatchLogsQueryDefinition =
  resource<CloudWatchLogsQueryDefinitionSchema>({
    type: "aws/cloudwatch-logs/CloudWatchLogsQueryDefinition",
    provider: "@notation/aws/resources",
    deletes: false,
    untested: true,
    // The blueprint doesn't say how soon a list has a new definition.
    readLagsCreate: true,
  });

const cloudWatchLogsQueryDefinitionSchema =
  cloudWatchLogsQueryDefinition.defineSchema({
    QueryDefinitionId: {
      propertyType: "computed",
      presence: "required",
      primaryKey: true,
      value: v.string(),
    },
    /** A slash puts the query in a folder of the console. */
    Name: {
      propertyType: "param",
      presence: "required",
      value: v.pipe(v.string(), v.minLength(1), v.maxLength(255)),
    },
    QueryString: {
      propertyType: "param",
      presence: "required",
      value: v.pipe(v.string(), v.minLength(1), v.maxLength(10_000)),
    },
    /** Logs Insights QL (`CWLI`), OpenSearch SQL or OpenSearch PPL. */
    QueryLanguage: {
      propertyType: "param",
      presence: "optional",
      value: v.picklist(values.queryLanguage),
    },
    /** The log groups to query. A SQL query names them in its text instead. */
    LogGroupNames: {
      propertyType: "param",
      presence: "optional",
      value: v.array(
        v.pipe(
          v.string(),
          v.regex(
            /^[.\-_/#A-Za-z0-9]{1,512}$/,
            "Expected the name of a log group, and not its ARN",
          ),
        ),
      ),
    },
    /** What `{{name}}` stands for in a query in Logs Insights QL. */
    Parameters: {
      propertyType: "param",
      presence: "optional",
      value: parameters,
    },
  } as const);

const SETTINGS = [
  "Name",
  "QueryString",
  "QueryLanguage",
  "LogGroupNames",
  "Parameters",
] as const;

/**
 * Untested. Replacement is disabled. A saved query of CloudWatch Logs Insights.
 * Create fails when a query has the name, although CloudWatch Logs allows it,
 * because an interrupted deploy can have saved it.
 *
 * Follows the blueprint `aws/cloudwatch-logs/query-definition` at version 1.0.0.
 */
export const CloudWatchLogsQueryDefinition =
  cloudWatchLogsQueryDefinitionSchema.defineOperations({
    create: async (params) => {
      const existing = await findDefinition(
        (entry) => entry.name === params.Name,
        params.Name,
      );
      if (existing) {
        throw new Error(
          `CloudWatch Logs already has a saved query named ${params.Name}, and Notation can't confirm that this deployment created it. Choose another name. If an earlier deploy was interrupted and saved the query ${existing.queryDefinitionId}, delete it and deploy again.`,
        );
      }
      const logs = cloudWatchLogsClient();
      try {
        // Without an ID, this saves a new query. The token stops the SDK from
        // saving another one when it repeats the request.
        const { queryDefinitionId } = await logs.putQueryDefinition({
          ...putRequest(params),
          clientToken: randomUUID(),
        });
        if (!queryDefinitionId) {
          throw new Error(
            `CloudWatch Logs returned no ID for the query ${params.Name}. Check the saved queries before you deploy again.`,
          );
        }
        return { QueryDefinitionId: queryDefinitionId };
      } catch (error) {
        throw mapToStandardCreateError(error);
      }
    },

    read: async ({ QueryDefinitionId }, _context, params) => ({
      QueryDefinitionId,
      ...observedSettings(
        SETTINGS,
        settingsOf(await readDefinition(QueryDefinitionId)),
        params,
      ),
    }),

    // An update without log groups removes them, and it isn't documented what
    // it does to the other settings. So it also sends what someone else has set.
    update: async ({ QueryDefinitionId }, patch, params) => {
      const live = settingsOf(await readDefinition(QueryDefinitionId));
      const logs = cloudWatchLogsClient();
      try {
        await logs.putQueryDefinition({
          ...putRequest({
            ...params,
            ...settingsToSend(SETTINGS, live, patch, params),
          }),
          queryDefinitionId: QueryDefinitionId,
        });
      } catch (error) {
        throw mapToStandardError(error);
      }
    },

    delete: async ({ QueryDefinitionId }) => {
      const logs = cloudWatchLogsClient();
      let success: boolean | undefined;
      try {
        ({ success } = await logs.deleteQueryDefinition({
          queryDefinitionId: QueryDefinitionId,
        }));
      } catch (error) {
        const known = matchError(error, logs.deleteQueryDefinition);
        if (known?.kind === "not found") return;
        throw mapToStandardError(error, { known });
      }
      if (success === false) {
        throw new Error(
          `CloudWatch Logs didn't delete the saved query ${QueryDefinitionId}, and gave no reason. Try again.`,
        );
      }
    },

    rejectChange: (previous, desired, { replace }) => {
      if (replace || !desired) return undefined;
      if (
        previous.QueryLanguage !== undefined &&
        desired.QueryLanguage === undefined
      ) {
        return "AWS doesn't document what an update without QueryLanguage does. Set it to the language that you want instead of removing it.";
      }
      if (
        previous.Parameters !== undefined &&
        desired.Parameters === undefined
      ) {
        return "AWS doesn't document what an update without Parameters does. Set Parameters to [] instead of removing it.";
      }
      return undefined;
    },
  });

export type CloudWatchLogsQueryDefinitionInstance = InstanceType<
  typeof CloudWatchLogsQueryDefinition
>;

type Params = CloudWatchLogsQueryDefinitionCreateParams;
type LiveDefinition = NonNullable<
  DescribeQueryDefinitionsOutput["queryDefinitions"]
>[number];

const putRequest = (params: Params): PutQueryDefinitionInput => ({
  name: params.Name,
  queryString: params.QueryString,
  queryLanguage: params.QueryLanguage,
  logGroupNames: params.LogGroupNames?.length
    ? params.LogGroupNames
    : undefined,
  parameters: params.Parameters,
});

/** Returns the live settings without empty lists that config doesn't set. */
const settingsOf = (live: LiveDefinition): Params => ({
  Name: live.name,
  QueryString: live.queryString,
  QueryLanguage: live.queryLanguage,
  LogGroupNames: live.logGroupNames?.length ? live.logGroupNames : undefined,
  Parameters: live.parameters?.length ? live.parameters : undefined,
});

async function readDefinition(id: string): Promise<LiveDefinition> {
  const live = await findDefinition((entry) => entry.queryDefinitionId === id);
  if (!live) {
    throw new ResourceNotFoundError(
      "CloudWatchLogsQueryDefinition was not found",
    );
  }
  return live;
}

async function findDefinition(
  matches: (entry: LiveDefinition) => boolean,
  queryDefinitionNamePrefix?: string,
): Promise<LiveDefinition | undefined> {
  const logs = cloudWatchLogsClient();
  let nextToken: string | undefined;
  try {
    do {
      const page = await logs.describeQueryDefinitions({
        queryDefinitionNamePrefix,
        nextToken,
      });
      const found = page.queryDefinitions?.find(matches);
      if (found) return found;
      nextToken = page.nextToken || undefined;
    } while (nextToken);
  } catch (error) {
    throw mapToStandardError(error);
  }
}
