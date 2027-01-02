// Checking level: untested

import * as v from "valibot";
import { matchError } from "@notation/blueprints-core";
import {
  Projects,
  type ProjectTokensOutput,
} from "@notation/blueprints-railway/projects";
import {
  findEntry,
  mapToCreatedError,
  mapToStandardCreateError,
  mapToStandardError,
  resource,
  ResourceCreationUnknownError,
  ResourceNotFoundError,
} from "@notation/resource";
import { projects } from "src/api/projects";

type ProjectTokenKey = { ProjectId: string; ProjectTokenId: string };

type ProjectTokenParams = {
  ProjectId: string;
  EnvironmentId: string;
  ProjectTokenName: string;
};

export type ProjectTokenSchema = {
  Key: ProjectTokenKey;
  CreateParams: ProjectTokenParams;
  UpdateParams: {};
  ReadResult: {};
};

const projectTokenSchema = resource<ProjectTokenSchema>({
  type: "railway/projects/ProjectToken",
  provider: "@notation/railway/resources",
  deletes: false,
  replaceCreatesFirst: true,
  untested: true,
}).defineSchema({
  ProjectId: {
    propertyType: "param",
    presence: "required",
    immutable: true,
    secondaryKey: true,
    value: v.string(),
  },
  ProjectTokenId: {
    propertyType: "computed",
    presence: "required",
    primaryKey: true,
    value: v.string(),
  },
  /** The environment that the token gives access to. */
  EnvironmentId: {
    propertyType: "param",
    presence: "required",
    immutable: true,
    value: v.string(),
  },
  ProjectTokenName: {
    propertyType: "param",
    presence: "required",
    immutable: true,
    value: v.pipe(v.string(), v.nonEmpty()),
  },
  /** The token's value. Railway returns it only when it creates the token. */
  Value: { propertyType: "credential", value: v.string() },
} as const);

const findToken = async (key: ProjectTokenKey) => {
  let found: ProjectTokensOutput["edges"][number] | undefined;
  try {
    found = await findEntry(
      async (after) => {
        const page = await projects.projectTokens({
          projectId: key.ProjectId,
          after,
        });
        const more = page.pageInfo?.hasNextPage;
        return {
          entries: page.edges,
          next: more !== false ? page.pageInfo?.endCursor : undefined,
          more,
        };
      },
      (entry) => [entry.node?.id],
      [key.ProjectTokenId],
      { needsList: true },
    );
  } catch (error) {
    throw mapToStandardError(error, {
      known: matchError(error, projects.projectTokens),
    });
  }
  if (!found) throw new ResourceNotFoundError("Project token was not found");
  return found.node;
};

/**
 * A token for one environment of a project, such as for a deploy from CI. Its
 * value is the credential `Value`, which another resource takes with
 * `token.credentials.Value`. State never holds the value.
 *
 * Deploy refuses a change, because Notation doesn't replace an untested
 * resource. To get another token, add a resource with another ID, and remove the
 * old one when nothing uses it any more.
 *
 * Untested. Follows the blueprint `railway/projects/project-token` at version
 * 1.0.0.
 */
export const ProjectToken = projectTokenSchema.defineOperations({
  create: async (params) => {
    let value: string;
    try {
      value = await projects.projectTokenCreate({
        input: {
          projectId: params.ProjectId,
          environmentId: params.EnvironmentId,
          name: params.ProjectTokenName,
        },
      });
    } catch (error) {
      throw mapToStandardCreateError(error, {
        known: matchError(error, projects.projectTokenCreate),
      });
    }
    if (!value) {
      throw lostToken(params, new Error("Railway didn't return the new token"));
    }
    // The create returns only the value. Names needn't be unique, so the list
    // can't tell which token is the new one, but the token itself can.
    try {
      const own = await new Projects({ projectToken: value }).projectToken({});
      if (!own?.id) throw new Error("Railway didn't return the token's ID");
      return { ProjectTokenId: own.id, Value: value };
    } catch (error) {
      throw lostToken(params, error);
    }
  },

  read: async (key) => {
    const token = await findToken(key);
    return {
      ...key,
      EnvironmentId: token.environmentId,
      ProjectTokenName: token.name,
    };
  },

  delete: async (key) => {
    try {
      await projects.projectTokenDelete({ id: key.ProjectTokenId });
    } catch (error) {
      // Railway documents no error for a token that is gone, so the list tells.
      const isGone = await findToken(key).then(
        () => false,
        (readError) => {
          if (ResourceNotFoundError.is(readError)) return true;
          throw readError;
        },
      );
      if (isGone) return;
      throw mapToStandardError(error, {
        known: matchError(error, projects.projectTokenDelete),
      });
    }
  },
});

export type ProjectTokenInstance = InstanceType<typeof ProjectToken>;

function lostToken({ ProjectTokenName }: ProjectTokenParams, error: unknown) {
  const cause = mapToCreatedError(error);
  return new ResourceCreationUnknownError(
    `${cause.message.replace(/\.$/, "")}. Railway created a token named ${ProjectTokenName}, but its ID is unknown. Delete it in the settings of the project before you deploy again.`,
    { cause },
  );
}
