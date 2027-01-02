// Checking level: untested
import * as v from "valibot";
import {
  resource,
  ResourceNotFoundError,
  type DefineResourceMeta,
} from "@notation/resource";
import { matchError } from "@notation/blueprints-core";
import type {
  CreateWebhookInput,
  CreateWebhookOutput,
} from "@notation/blueprints-aws-codebuild";
import { change, remove } from "src/resources/utils/calls";
import { mapToStandardCreateError } from "src/resources/utils/errors";
import { optionalPackage } from "src/resources/utils/optional-package";
import { removedMember } from "src/resources/utils/removed-member";
import { inConfigForm } from "src/resources/utils/same-form";
import { observedSettings, settingsToSend } from "src/resources/utils/settings";
import { keepContext, waiting } from "src/resources/utils/wait";
import { codeBuildClient } from "./client";
import { CodeBuildProject } from "./code-build-project";

const values = (
  await optionalPackage(
    "codebuild",
    () => import("@notation/blueprints-aws-codebuild/webhook"),
  )
).values;

const text = v.pipe(v.string(), v.minLength(1));

const filterGroups = v.array(
  v.pipe(
    v.array(
      v.strictObject({
        type: v.picklist([
          "EVENT",
          "BASE_REF",
          "HEAD_REF",
          "ACTOR_ACCOUNT_ID",
          "FILE_PATH",
          "COMMIT_MESSAGE",
          "WORKFLOW_NAME",
          "TAG_NAME",
          "RELEASE_NAME",
          "REPOSITORY_NAME",
          "ORGANIZATION_NAME",
        ]),
        pattern: text,
        excludeMatchedPattern: v.optional(v.boolean()),
      }),
    ),
    v.check(
      (group) => group.some(({ type }) => type === "EVENT"),
      "Expected an EVENT filter in each group",
    ),
  ),
);

const pullRequestBuildPolicy = v.strictObject({
  requiresCommentApproval: v.picklist(
    values["pullRequestBuildPolicy.requiresCommentApproval"],
  ),
  approverRoles: v.optional(
    v.array(v.picklist(values["pullRequestBuildPolicy.approverRoles"])),
  ),
});

const scopeConfiguration = v.strictObject({
  name: text,
  domain: v.optional(text),
  scope: v.picklist(values["scopeConfiguration.scope"]),
});

export type CodeBuildWebhookKey = { ProjectName: string };

export type CodeBuildWebhookUpdateParams = {
  BranchFilter?: string;
  FilterGroups?: v.InferOutput<typeof filterGroups>;
  BuildType?: (typeof values)["buildType"][number];
  PullRequestBuildPolicy?: v.InferOutput<typeof pullRequestBuildPolicy>;
};

export type CodeBuildWebhookCreateParams = CodeBuildWebhookKey &
  CodeBuildWebhookUpdateParams & {
    ScopeConfiguration?: v.InferOutput<typeof scopeConfiguration>;
  };

export type CodeBuildWebhookSchema = {
  Key: CodeBuildWebhookKey;
  CreateParams: CodeBuildWebhookCreateParams;
  UpdateParams: CodeBuildWebhookUpdateParams;
  ReadResult: {};
};

const NAME = "CodeBuildWebhook";
const MANUAL = "CodeBuildManualWebhook";

const optional = { propertyType: "param", presence: "optional" } as const;
const fixed = (name: string) =>
  ({
    immutable: true,
    rejectReplace: () =>
      `CodeBuild can't change ${name} of a webhook, and a new webhook would miss the events until it exists. Set ${name} back, or remove the webhook from your code, deploy, and add it again.`,
  }) as const;

const shared = {
  ProjectName: {
    propertyType: "param",
    presence: "required",
    ...fixed("ProjectName"),
    primaryKey: true,
    value: v.pipe(
      v.string(),
      v.regex(
        /^[A-Za-z0-9][A-Za-z0-9\-_]{1,149}$/,
        "Expected 2 to 150 letters, digits, hyphens and underscores that start with a letter or digit",
      ),
    ),
  },
  /** A regular expression for the branches to build. Prefer `FilterGroups`. */
  BranchFilter: { ...optional, value: v.string() },
  /**
   * The events that start a build. An event has to match each filter of one
   * group. Without it, every event of the source starts a build.
   */
  FilterGroups: { ...optional, value: filterGroups },
  /** By default, `BUILD`. */
  BuildType: { ...optional, value: v.picklist(values.buildType) },
  /** Whose pull requests need a comment of an approver before a build. */
  PullRequestBuildPolicy: { ...optional, value: pullRequestBuildPolicy },
  /** For a webhook of a whole organization, enterprise or group. */
  ScopeConfiguration: {
    ...optional,
    ...fixed("ScopeConfiguration"),
    value: scopeConfiguration,
  },
} as const;

const meta = {
  provider: "@notation/aws/resources/codebuild",
  requireCreateResult: true,
  untested: true,
  // CodeBuild deletes the webhook with its project.
  blocksDeleteOf: [CodeBuildProject.type],
} satisfies Partial<DefineResourceMeta>;

/** What both classes do in the same way. */
const operations = (type: string) => ({
  read: async (
    { ProjectName }: CodeBuildWebhookKey,
    context: Context,
    params?: Partial<CodeBuildWebhookCreateParams>,
  ) => {
    const live = await readWebhook(type, ProjectName);
    checkStatus(ProjectName, live, context);
    return { ProjectName, ...readSettings(live, params) };
  },

  update: async (
    { ProjectName }: CodeBuildWebhookKey,
    patch: object,
    params: CodeBuildWebhookUpdateParams,
    _state: unknown,
    context: Context,
  ) => {
    const live = await readWebhook(type, ProjectName);
    checkStatus(ProjectName, live, context);
    const settings = settingsToSend(
      SETTINGS,
      liveSettings(live),
      patch,
      params,
    );
    await change(() =>
      codeBuildClient().updateWebhook({
        projectName: ProjectName,
        ...requestSettings({
          ...settings,
          PullRequestBuildPolicy: withLiveRoles(
            live.pullRequestBuildPolicy,
            settings.PullRequestBuildPolicy,
          ),
        }),
        // An empty filter builds all branches.
        ...("BranchFilter" in patch && {
          branchFilter: params.BranchFilter ?? "",
        }),
      }),
    );
  },

  delete: async (
    { ProjectName }: CodeBuildWebhookKey,
    _state: unknown,
    context: Context,
  ) =>
    keepContext(context, async () => {
      const live = await findWebhook(ProjectName);
      if (!live) return;
      if (!context?.deleting && live.status !== "DELETING") {
        await remove(() =>
          codeBuildClient().deleteWebhook({ projectName: ProjectName }),
        );
      }
      throw waiting(`CodeBuild to delete ${nameOf(ProjectName)}`, context, {
        deleting: true,
      });
    }),
});

const refuseRemoval = (
  previous: CodeBuildWebhookUpdateParams,
  desired: CodeBuildWebhookUpdateParams,
) => {
  const removed = (
    ["FilterGroups", "BuildType", "PullRequestBuildPolicy"] as const
  )
    .map((name) => removedMember(previous[name], desired[name], name))
    .find(Boolean);
  return (
    removed &&
    `AWS doesn't say how to remove ${removed} of a webhook. Set it to another value instead.`
  );
};

const codeBuildWebhookSchema = resource<CodeBuildWebhookSchema>({
  ...meta,
  type: "aws/codebuild/CodeBuildWebhook",
  deletes: false,
}).defineSchema(shared);

/**
 * Untested. Replacement is disabled. Starts a build of a CodeBuild project when
 * something happens in its repository. CodeBuild registers the webhook with the
 * provider of the repository, and keeps its secret.
 *
 * Follows the blueprint `aws/codebuild/webhook` at version 1.0.0.
 */
export const CodeBuildWebhook = codeBuildWebhookSchema.defineOperations({
  ...operations(NAME),

  create: async (params) => {
    await createWebhook(params);
  },

  rejectChange: (previous, desired, { replace }) => {
    if (replace) {
      return "Replacing this CodeBuildWebhook would miss the events of the repository until the new one exists.";
    }
    return desired && refuseRemoval(previous, desired);
  },
});

export type CodeBuildWebhookInstance = InstanceType<typeof CodeBuildWebhook>;

const codeBuildManualWebhookSchema = resource<CodeBuildWebhookSchema>({
  ...meta,
  type: "aws/codebuild/CodeBuildManualWebhook",
  deletes: "payload URL and secret, which the webhook in GitHub uses",
}).defineSchema({
  ...shared,
  /** The address that GitHub sends the events to. It contains a token. */
  PayloadUrl: { propertyType: "credential", value: v.string() },
  /** The secret that GitHub signs the events with. */
  Secret: { propertyType: "credential", value: v.string() },
} as const);

/**
 * Untested. Replacement is disabled. The CodeBuild side of a GitHub webhook
 * that you register yourself. Its `PayloadUrl` and `Secret` are credentials,
 * which another resource takes with `webhook.credentials.Secret`. State never
 * holds them.
 *
 * Follows the blueprint `aws/codebuild/webhook` at version 1.0.0.
 */
export const CodeBuildManualWebhook =
  codeBuildManualWebhookSchema.defineOperations({
    ...operations(MANUAL),

    create: async (params) => {
      const { payloadUrl, secret } = await createWebhook(params, true);
      if (!payloadUrl || !secret) {
        throw new Error(
          `CodeBuild didn't return the payload URL and the secret of ${nameOf(params.ProjectName)}. Delete the webhook in CodeBuild before you deploy again.`,
        );
      }
      return { PayloadUrl: payloadUrl, Secret: secret };
    },

    rotate: {
      PayloadUrl: async ({ ProjectName }) => {
        const { payloadUrl } = await readWebhook(MANUAL, ProjectName);
        if (payloadUrl) return payloadUrl;
        throw new Error(
          `CodeBuild didn't return the payload URL of ${nameOf(ProjectName)}. ${AGAIN}`,
        );
      },
      // The live settings go along, because AWS doesn't say what an update
      // does to those that it leaves out.
      Secret: async ({ ProjectName }) => {
        const live = await readWebhook(MANUAL, ProjectName);
        const { webhook } = await change(() =>
          codeBuildClient().updateWebhook({
            projectName: ProjectName,
            ...requestSettings(liveSettings(live)),
            rotateSecret: true,
          }),
        );
        if (webhook?.secret) return webhook.secret;
        throw new Error(
          `CodeBuild didn't return the new secret of ${nameOf(ProjectName)}. ${AGAIN}`,
        );
      },
    },

    rejectChange: (previous, desired, { replace }) => {
      if (replace) {
        return "Replacing this CodeBuildManualWebhook would change its payload URL and secret, so the webhook in GitHub would stop working.";
      }
      return desired && refuseRemoval(previous, desired);
    },
  });

export type CodeBuildManualWebhookInstance = InstanceType<
  typeof CodeBuildManualWebhook
>;

type Context = Parameters<typeof waiting>[1];
type Settings = CodeBuildWebhookUpdateParams;

/** The fields that AWS returns. Which ones depends on the webhook. */
type LiveWebhook = Partial<CreateWebhookOutput["webhook"]>;

const AGAIN =
  "Remove the webhook from your code, deploy, and add it again to get new ones.";
const SETTINGS = [
  "BranchFilter",
  "FilterGroups",
  "BuildType",
  "PullRequestBuildPolicy",
] as const;

const nameOf = (project: string) => `the webhook of the project ${project}`;

/** A project has one webhook, and only a read of the project returns it. */
async function findWebhook(project: string): Promise<LiveWebhook | undefined> {
  const { projects } = await change(() =>
    codeBuildClient().batchGetProjects({ names: [project] }),
  );
  const webhook = projects?.find(({ name }) => name === project)?.webhook;
  return (webhook as LiveWebhook | undefined) ?? undefined;
}

async function readWebhook(type: string, project: string) {
  const live = await findWebhook(project);
  if (live) return live;
  throw new ResourceNotFoundError(`${type} was not found`);
}

async function createWebhook(
  params: CodeBuildWebhookCreateParams,
  manualCreation?: true,
): Promise<LiveWebhook> {
  const { ProjectName, ScopeConfiguration } = params;
  const taken = (cause?: unknown) =>
    new Error(
      `Refusing to take over ${nameOf(ProjectName)}, which already exists. A project has only one webhook. If an interrupted deploy made it, delete it in CodeBuild and deploy again.`,
      { cause },
    );
  if (await findWebhook(ProjectName)) throw taken();
  try {
    const { webhook } = await codeBuildClient().createWebhook({
      projectName: ProjectName,
      ...requestSettings(params),
      scopeConfiguration: ScopeConfiguration,
      ...(manualCreation && { manualCreation }),
    });
    return webhook ?? {};
  } catch (error) {
    if (matchError(error)?.kind === "already exists") throw taken(error);
    throw mapToStandardCreateError(error);
  }
}

function checkStatus(
  project: string,
  { status, statusMessage }: LiveWebhook,
  context: Context,
): void {
  if (status === "CREATE_FAILED") {
    throw new Error(
      `CodeBuild couldn't create ${nameOf(project)}: ${statusMessage || "it gave no reason"}. Fix the cause, delete the webhook in CodeBuild, and deploy again.`,
    );
  }
  if (status === "CREATING" || status === "DELETING") {
    throw waiting(`${nameOf(project)}, which is ${status}`, context);
  }
}

const liveSettings = (live: LiveWebhook): Settings => ({
  // An empty filter is the same as none.
  BranchFilter: live.branchFilter || undefined,
  FilterGroups: live.filterGroups?.length
    ? (live.filterGroups as Settings["FilterGroups"])
    : undefined,
  BuildType: live.buildType,
  PullRequestBuildPolicy: live.pullRequestBuildPolicy,
});

const requestSettings = (
  settings: Settings,
): Omit<CreateWebhookInput, "projectName"> => ({
  branchFilter: settings.BranchFilter,
  filterGroups: settings.FilterGroups,
  buildType: settings.BuildType,
  pullRequestBuildPolicy: settings.PullRequestBuildPolicy,
});

/**
 * Adds the live approver roles that config doesn't set, because the read doesn't
 * show them. They only apply if a build can need an approval. `refuseRemoval`
 * refuses to remove those that config had.
 */
const withLiveRoles = (
  live: Settings["PullRequestBuildPolicy"],
  policy: Settings["PullRequestBuildPolicy"],
): Settings["PullRequestBuildPolicy"] =>
  policy &&
  policy.requiresCommentApproval !== "DISABLED" &&
  live?.approverRoles?.length
    ? { approverRoles: live.approverRoles, ...policy }
    : policy;

/** The secret and the payload URL never get into a read. */
function readSettings(
  live: LiveWebhook,
  params: Settings | undefined,
): Settings {
  const settings = liveSettings(live);
  const filters = {
    BranchFilter: inConfigForm(params?.BranchFilter, settings.BranchFilter),
    FilterGroups: inConfigForm(params?.FilterGroups, settings.FilterGroups),
  };
  return {
    ...(Object.fromEntries(
      Object.entries(filters).filter(([, value]) => value !== undefined),
    ) as Settings),
    ...observedSettings<Settings>(
      ["BuildType", "PullRequestBuildPolicy"],
      settings,
      params,
    ),
  };
}
