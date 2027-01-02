// Checking level: untested
import * as v from "valibot";
import { resource, ResourceNotFoundError } from "@notation/resource";
import { matchError } from "@notation/blueprints-core";
import { change, remove } from "src/resources/utils/calls";
import {
  isSet,
  knownValue,
  refusePlainSecret,
} from "src/resources/utils/config-params";
import { mapToStandardCreateError } from "src/resources/utils/errors";
import { optionalPackage } from "src/resources/utils/optional-package";
import { observedSettings } from "src/resources/utils/settings";
import { codeBuildClient } from "./client";

const values = (
  await optionalPackage(
    "codebuild",
    () => import("@notation/blueprints-aws-codebuild/source-credential"),
  )
).values;

const AUTH_TYPES = [
  "PERSONAL_ACCESS_TOKEN",
  "BASIC_AUTH",
  "CODECONNECTIONS",
  "SECRETS_MANAGER",
] as const;

export type CodeBuildSourceCredentialKey = {
  ServerType: (typeof values)["serverType"][number];
};

export type CodeBuildSourceCredentialUpdateParams = {
  AuthType: (typeof AUTH_TYPES)[number];
  Token?: string;
  Username?: string;
  Resource?: string;
};

export type CodeBuildSourceCredentialCreateParams =
  CodeBuildSourceCredentialKey & CodeBuildSourceCredentialUpdateParams;

export type CodeBuildSourceCredentialSchema = {
  Key: CodeBuildSourceCredentialKey;
  CreateParams: CodeBuildSourceCredentialCreateParams;
  UpdateParams: CodeBuildSourceCredentialUpdateParams;
  ReadResult: { Arn: string };
};

const codeBuildSourceCredentialSchema =
  resource<CodeBuildSourceCredentialSchema>({
    type: "aws/codebuild/CodeBuildSourceCredential",
    provider: "@notation/aws/resources/codebuild",
    deletes: "credential, which every project without its own one uses",
    requireCreateResult: true,
    untested: true,
  }).defineSchema({
    /** An account has one credential for each of these in a Region. */
    ServerType: {
      propertyType: "param",
      presence: "required",
      primaryKey: true,
      immutable: true,
      rejectReplace: () =>
        "Each ServerType has its own credential. Set ServerType back, or declare another credential with its own ID, move the projects to it, and then remove this one.",
      value: v.picklist(values.serverType),
    },
    AuthType: {
      propertyType: "param",
      presence: "required",
      value: v.picklist(
        AUTH_TYPES,
        "Expected PERSONAL_ACCESS_TOKEN, BASIC_AUTH, CODECONNECTIONS or SECRETS_MANAGER. Only the CodeBuild console can connect with OAUTH",
      ),
    },
    /** The access token, or the app password or API token of Bitbucket. */
    Token: {
      propertyType: "param",
      presence: "optional",
      sensitive: true,
      value: v.pipe(v.string(), v.minLength(1)),
    },
    /** The Bitbucket user of `BASIC_AUTH`. AWS never returns it. */
    Username: {
      propertyType: "param",
      presence: "optional",
      value: v.pipe(v.string(), v.minLength(1)),
    },
    /** The ARN of the connection or of the secret that holds the token. */
    Resource: {
      propertyType: "param",
      presence: "optional",
      value: v.pipe(
        v.string(),
        v.regex(
          /^arn:/,
          "Expected the ARN of a connection or a secret. Put a token in Token",
        ),
      ),
    },
    Arn: { propertyType: "computed", presence: "optional", value: v.string() },
  } as const);

/**
 * Untested. Replacement is disabled. The credential that CodeBuild uses for all
 * repositories of one provider in the account and Region. Create fails when the
 * provider already has one, and deploy doesn't take it over.
 *
 * Follows the blueprint `aws/codebuild/source-credential` at version 1.0.0.
 */
export const CodeBuildSourceCredential =
  codeBuildSourceCredentialSchema.defineOperations({
    create: async (params) => {
      const { ServerType } = params;
      const taken = (cause?: unknown) =>
        new Error(
          `Refusing to take over the ${ServerType} credential of CodeBuild, which already exists. All projects of the account in this Region can use it. If an interrupted deploy made it, delete it in CodeBuild and deploy again.`,
          { cause },
        );
      if (await findCredential(ServerType)) throw taken();
      try {
        await codeBuildClient().importSourceCredentials({
          ...request(ServerType, params),
          // By default, CodeBuild replaces the credential of someone else.
          shouldOverwrite: false,
        });
      } catch (error) {
        if (matchError(error)?.kind === "already exists") throw taken(error);
        throw mapToStandardCreateError(error);
      }
    },

    // AWS never returns the token and the user name.
    read: async ({ ServerType }, _context, params) => {
      const live = await findCredential(ServerType);
      if (!live) {
        throw new ResourceNotFoundError(
          "CodeBuildSourceCredential was not found",
        );
      }
      return {
        ServerType,
        AuthType: live.authType as (typeof AUTH_TYPES)[number],
        ...observedSettings<{ Resource?: string }>(
          ["Resource"],
          { Resource: live.resource },
          params,
        ),
        Arn: live.arn,
      };
    },

    update: async ({ ServerType }, _patch, params) => {
      await change(() =>
        codeBuildClient().importSourceCredentials({
          ...request(ServerType, params),
          shouldOverwrite: true,
        }),
      );
    },

    delete: async ({ ServerType }) => {
      const live = await findCredential(ServerType);
      if (!live) return;
      await remove(() =>
        codeBuildClient().deleteSourceCredentials({ arn: live.arn }),
      );
    },

    rejectChange: (_previous, _desired, { replace }) =>
      replace
        ? "Replacing this CodeBuildSourceCredential would leave all projects that use it without access to their repositories until the new one exists."
        : undefined,

    deriveParams: ({ config }) => {
      refusePlainSecret(config, "Token");
      const problem = authProblem(config);
      if (problem) throw new Error(problem);
      return {};
    },
  });

export type CodeBuildSourceCredentialInstance = InstanceType<
  typeof CodeBuildSourceCredential
>;

type Params = CodeBuildSourceCredentialUpdateParams;

const NEEDS = {
  PERSONAL_ACCESS_TOKEN: ["Token"],
  BASIC_AUTH: ["Token", "Username"],
  CODECONNECTIONS: ["Resource"],
  SECRETS_MANAGER: ["Resource"],
} as const satisfies Record<Params["AuthType"], readonly (keyof Params)[]>;

/** It doesn't read the token, which would make deploy load it. */
function authProblem(
  config: Partial<CodeBuildSourceCredentialCreateParams>,
): string | undefined {
  const AuthType = knownValue(config, "AuthType");
  if (AuthType === undefined) return undefined;
  const needs: readonly string[] = NEEDS[AuthType] ?? [];
  const missing = needs.find((name) => !isSet(config, name));
  if (missing) return `AuthType ${AuthType} needs ${missing}.`;
  const extra = ["Token", "Username", "Resource"].find(
    (name) => !needs.includes(name) && isSet(config, name),
  );
  if (extra) return `AuthType ${AuthType} can't have ${extra}.`;
  const server = knownValue(config, "ServerType");
  return AuthType === "BASIC_AUTH" && server && server !== "BITBUCKET"
    ? "Only BITBUCKET can have AuthType BASIC_AUTH."
    : undefined;
}

function request(
  serverType: CodeBuildSourceCredentialKey["ServerType"],
  { AuthType, Token, Username, Resource }: Params,
) {
  const token = Resource ?? Token;
  // A credential that didn't change reaches update as undefined.
  if (!token) {
    throw new Error(
      `CodeBuild needs the token again to change its ${serverType} credential. Change the version of the credential source of Token too, so that deploy sends it.`,
    );
  }
  return { serverType, authType: AuthType, token, username: Username };
}

async function findCredential(
  ServerType: CodeBuildSourceCredentialKey["ServerType"],
) {
  const { sourceCredentialsInfos } = await change(() =>
    codeBuildClient().listSourceCredentials({}),
  );
  return sourceCredentialsInfos?.find(
    ({ serverType }) => serverType === ServerType,
  );
}
