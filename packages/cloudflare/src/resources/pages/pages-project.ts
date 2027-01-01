// Checking level: standard

import * as v from "valibot";
import {
  isUnknownAfterApply,
  resource,
  ResourceNotFoundError,
} from "@notation/resource";
import { errorMetadata } from "@notation/blueprints-core";
import type {
  CreateProjectInput,
  GetProjectOutput,
} from "@notation/blueprints-cloudflare/pages";
import { values } from "@notation/blueprints-cloudflare/pages/project";
import { accountId } from "src/api/client";
import { mapToStandardCreateError, mapToStandardError } from "src/api/errors";
import { pages } from "src/api/pages";

// `exactOptional` refuses a property that is set to `undefined`. State is JSON,
// which drops such a property, so each deploy would see a changed config.
const optional = v.exactOptional;

const binding = <T extends v.ObjectEntries>(entries: T) =>
  optional(v.record(v.string(), v.strictObject(entries)));

const buildConfigSchema = v.strictObject({
  /** Whether builds keep a cache for later builds. */
  build_caching: optional(v.boolean()),
  build_command: optional(v.string()),
  /** The directory that the build writes the site to. */
  destination_dir: optional(v.string()),
  /** The directory that the build command runs in. */
  root_dir: optional(v.string()),
});

const environmentSchema = v.strictObject({
  always_use_latest_compatibility_date: optional(v.boolean()),
  build_image_major_version: optional(v.pipe(v.number(), v.integer())),
  compatibility_date: optional(v.string()),
  compatibility_flags: optional(v.array(v.string())),
  /** Variables and secrets of builds and of Pages Functions, by name. */
  env_vars: binding({
    type: v.picklist(values["deployment_configs.production.env_vars[].type"]),
    value: v.string(),
  }),
  /** Whether requests skip the Functions when Cloudflare can't run them. */
  fail_open: optional(v.boolean()),
  limits: optional(v.strictObject({ cpu_ms: v.pipe(v.number(), v.integer()) })),
  placement: optional(v.strictObject({ mode: v.string() })),
  usage_model: optional(
    v.picklist(values["deployment_configs.production.usage_model"]),
  ),

  // The bindings of Pages Functions, by the name that the code reads.
  analytics_engine_datasets: binding({ dataset: v.string() }),
  d1_databases: binding({ id: v.string() }),
  durable_object_namespaces: binding({ namespace_id: v.string() }),
  hyperdrive_bindings: binding({ id: v.string() }),
  kv_namespaces: binding({ namespace_id: v.string() }),
  mtls_certificates: binding({ certificate_id: v.string() }),
  queue_producers: binding({ name: v.string() }),
  r2_buckets: binding({
    name: v.string(),
    jurisdiction: optional(v.string()),
  }),
  services: binding({
    service: v.string(),
    entrypoint: optional(v.string()),
    environment: optional(v.string()),
  }),
  vectorize_bindings: binding({ index_name: v.string() }),
});

const deploymentConfigsSchema = v.strictObject({
  preview: optional(environmentSchema),
  production: optional(environmentSchema),
});

const sourceSchema = v.strictObject({
  type: v.picklist(values["source.type"]),
  config: v.strictObject({
    owner: v.string(),
    owner_id: v.string(),
    repo_name: v.string(),
    repo_id: v.string(),
    production_branch: v.string(),
    deployments_enabled: v.boolean(),
    production_deployments_enabled: v.boolean(),
    pr_comments_enabled: v.boolean(),
    preview_deployment_setting: v.picklist(
      values["source.config.preview_deployment_setting"],
    ),
    preview_branch_includes: v.array(v.string()),
    preview_branch_excludes: v.array(v.string()),
    path_includes: v.array(v.string()),
    path_excludes: v.array(v.string()),
  }),
});

export type PagesBuildConfig = v.InferOutput<typeof buildConfigSchema>;
export type PagesDeploymentConfigs = v.InferOutput<
  typeof deploymentConfigsSchema
>;
export type PagesSource = v.InferOutput<typeof sourceSchema>;

type PagesProjectKey = { AccountId: string; ProjectName: string };

type PagesProjectParams = {
  ProductionBranch: string;
  BuildConfig?: PagesBuildConfig;
  DeploymentConfigs?: PagesDeploymentConfigs;
  Source?: PagesSource;
};

export type PagesProjectSchema = {
  Key: PagesProjectKey;
  CreateParams: PagesProjectKey & PagesProjectParams;
  UpdateParams: PagesProjectParams;
  ReadResult: { ProjectId: string; Subdomain: string };
};

const pagesProject = resource<PagesProjectSchema>({
  type: "cloudflare/pages/PagesProject",
  provider: "@notation/cloudflare/resources",
  deletes: "deployments",
  requireCreateResult: true,
});

const pagesProjectSchema = pagesProject.defineSchema({
  AccountId: {
    propertyType: "param",
    presence: "required",
    immutable: true,
    secondaryKey: true,
    rejectReplace: (previous, desired) =>
      `CLOUDFLARE_ACCOUNT_ID is ${desired}, but this Pages project was created in the account ${previous}. A project can't move to another account, and replacing it would delete its deployments. Set CLOUDFLARE_ACCOUNT_ID back to ${previous}, or deploy to another stage.`,
    value: v.string(),
  },
  /** The project's name, from which Cloudflare makes its pages.dev subdomain. */
  ProjectName: {
    propertyType: "param",
    presence: "required",
    immutable: true,
    primaryKey: true,
    rejectReplace: (previous, desired) =>
      `Deploy can't rename the Pages project ${previous} to ${desired}, because replacing it would delete its deployments. Set ProjectName back to ${previous}. To use the new name, declare another project with a new ID.`,
    value: v.pipe(
      v.string(),
      v.regex(
        /^[a-z0-9][a-z0-9-]*$/,
        "A Pages project name must have only lowercase letters, digits and hyphens, and can't start with a hyphen.",
      ),
    ),
  },
  /** The Git branch whose deployments go to production. */
  ProductionBranch: {
    propertyType: "param",
    presence: "required",
    value: v.string(),
  },
  /** How Cloudflare builds a project that is connected to a Git repository. */
  BuildConfig: {
    propertyType: "param",
    presence: "optional",
    value: buildConfigSchema,
  },
  /** The settings, variables and bindings of preview and production deployments. */
  DeploymentConfigs: {
    propertyType: "param",
    presence: "optional",
    sensitive: { path: ["*", "env_vars", "*", "value"] },
    value: deploymentConfigsSchema,
  },
  /** The Git repository that Cloudflare builds the project from. */
  Source: {
    propertyType: "param",
    presence: "optional",
    value: sourceSchema,
  },
  ProjectId: {
    propertyType: "computed",
    presence: "required",
    value: v.string(),
  },
  /** The project's hostname, such as `shop.pages.dev`. */
  Subdomain: {
    propertyType: "computed",
    presence: "required",
    value: v.string(),
  },
} as const);

const keyRequest = (key: PagesProjectKey) => ({
  account_id: key.AccountId,
  project_name: key.ProjectName,
});

const settingsRequest = (
  params: PagesProjectParams,
): Omit<CreateProjectInput, "account_id" | "name"> => ({
  production_branch: params.ProductionBranch,
  build_config: params.BuildConfig,
  deployment_configs: withoutKnownSecrets(params.DeploymentConfigs),
  source: params.Source,
});

/**
 * Leaves out each variable whose value is `undefined`. An update gets this in
 * place of a credential that the project already has. Cloudflare keeps the
 * variables that a request leaves out.
 */
function withoutKnownSecrets(
  configs: PagesDeploymentConfigs | undefined,
): PagesDeploymentConfigs | undefined {
  return (
    configs &&
    Object.fromEntries(
      Object.entries(configs).map(([environment, config]) => [
        environment,
        config.env_vars
          ? {
              ...config,
              env_vars: Object.fromEntries(
                Object.entries(config.env_vars).filter(
                  ([, { value }]) => value !== undefined,
                ),
              ),
            }
          : config,
      ]),
    )
  );
}

type Tree = Record<string, unknown>;

const isTree = (value: unknown): value is Tree =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/**
 * The part of `actual` that `wanted` sets. Cloudflare also returns defaults and
 * settings that the config doesn't have, which aren't drift.
 */
function pickSet(actual: unknown, wanted: Tree): Tree {
  const picked: Tree = {};
  if (!isTree(actual)) return picked;
  for (const [key, value] of Object.entries(wanted)) {
    const found = Object.hasOwn(actual, key) ? actual[key] : undefined;
    if (found === undefined || found === null) continue;
    picked[key] = isTree(value) ? pickSet(found, value) : found;
  }
  return picked;
}

function readDeploymentConfigs(
  project: GetProjectOutput,
  wanted: PagesDeploymentConfigs,
): PagesDeploymentConfigs {
  const read = pickSet(
    project.deployment_configs,
    wanted,
  ) as PagesDeploymentConfigs;
  const upgrade = project.build_image_auto_upgrade;
  for (const environment of ["preview", "production"] as const) {
    const config = read[environment];
    const configured = wanted[environment];
    if (!config || !configured) continue;
    // Cloudflare returns an empty string as the value of a secret, so the
    // read can only tell that the secret exists.
    for (const [name, variable] of Object.entries(config.env_vars ?? {})) {
      if (variable.type === "secret_text") {
        variable.value = configured.env_vars![name]!.value;
      }
    }
    // Cloudflare builds a project that is set to a retired image with a newer
    // one, and then returns the newer version.
    if (
      upgrade &&
      configured.build_image_major_version === upgrade.from_version &&
      config.build_image_major_version === upgrade.to_version
    ) {
      config.build_image_major_version = upgrade.from_version;
    }
  }
  return read;
}

/** The path of a setting that `previous` has and `desired` doesn't. */
function findRemoved(previous: Tree, desired: Tree): string | undefined {
  for (const [key, value] of Object.entries(previous)) {
    if (value === undefined) continue;
    const next = Object.hasOwn(desired, key) ? desired[key] : undefined;
    if (next === undefined) return key;
    if (!isTree(value) || !isTree(next) || isUnknownAfterApply(next)) continue;
    // A variable always has its two members, and its value can be the marker
    // of a credential.
    if ("$credential" in value) continue;
    const removed = findRemoved(value, next);
    if (removed) return `${key}.${removed}`;
  }
  return undefined;
}

// The blueprint lists no error for a missing project.
const isNotFound = (error: unknown) => errorMetadata(error)?.status === 404;

async function getProject(
  key: PagesProjectKey,
): Promise<GetProjectOutput | undefined> {
  try {
    return await pages.getProject(keyRequest(key));
  } catch (error) {
    if (isNotFound(error)) return undefined;
    throw mapToStandardError(error);
  }
}

/**
 * A Cloudflare Pages project: its build settings, its Git repository, and the
 * variables and bindings of its preview and production deployments. It doesn't
 * upload a site. Create fails when the account has a project with the name.
 *
 * Deploy manages only the settings that the config has. It refuses to remove a
 * setting, because Cloudflare keeps what an update leaves out.
 *
 * Follows the blueprint `cloudflare/pages/project` at version 1.0.0.
 */
export const PagesProject = pagesProjectSchema.defineOperations({
  create: async (params) => {
    if (await getProject(params)) {
      throw new Error(
        `The Cloudflare account ${params.AccountId} already has a Pages project named ${params.ProjectName}. Give this project another name. If an interrupted deploy made the project, check that it has no deployments that you need, delete it and deploy again.`,
      );
    }
    try {
      await pages.createProject({
        account_id: params.AccountId,
        name: params.ProjectName,
        ...settingsRequest(params),
      });
    } catch (error) {
      throw mapToStandardCreateError(error);
    }
  },

  read: async (key, _context, params) => {
    const project = await getProject(key);
    if (!project) throw new ResourceNotFoundError("Pages project not found");
    return {
      ...key,
      ProjectId: project.id,
      Subdomain: project.subdomain,
      ProductionBranch: project.production_branch,
      ...(params?.BuildConfig && {
        BuildConfig: pickSet(project.build_config, params.BuildConfig),
      }),
      ...(params?.DeploymentConfigs && {
        DeploymentConfigs: readDeploymentConfigs(
          project,
          params.DeploymentConfigs,
        ),
      }),
      // Without a source, the read leaves the param out, so deploy doesn't try
      // to connect a project again that was disconnected in the dashboard. The
      // blueprint doesn't say whether the update can do that.
      ...(params?.Source &&
        project.source && {
          Source: pickSet(project.source, params.Source) as PagesSource,
        }),
    };
  },

  update: async (key, _patch, params) => {
    try {
      await pages.updateProject({
        ...keyRequest(key),
        ...settingsRequest(params),
      });
    } catch (error) {
      throw mapToStandardError(error);
    }
  },

  delete: async (key) => {
    try {
      await pages.deleteProject(keyRequest(key));
    } catch (error) {
      if (isNotFound(error)) return;
      throw mapToStandardError(error);
    }
  },

  rejectChange: (previous, desired, { replace }) => {
    if (replace) {
      return "Replacing this Pages project deletes it with all of its deployments, and its site stops until you deploy the site again.";
    }
    if (!desired || isUnknownAfterApply(desired)) return undefined;
    if (!previous.Source && desired.Source) {
      return "Source can't be added to a project that was created without it. Declare another project with a new ID and name.";
    }
    const names = ["BuildConfig", "DeploymentConfigs", "Source"] as const;
    const pick = (params: Partial<PagesProjectParams>) =>
      Object.fromEntries(names.map((name) => [name, params[name]]));
    const removed = findRemoved(pick(previous), pick(desired));
    return removed
      ? `${removed} can't be removed, because Cloudflare keeps a setting that an update leaves out. Set it to another value instead.`
      : undefined;
  },

  deriveParams: () => ({ AccountId: accountId() }),
});

export type PagesProjectInstance = InstanceType<typeof PagesProject>;
