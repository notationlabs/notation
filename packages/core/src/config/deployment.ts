import fs from "node:fs";
import path from "node:path";
import { configPath, fromProjectRoot } from "src/utils/paths";
import {
  resolveModuleGlobs,
  type ModuleGlobs,
  type NotationConfig,
} from "./config";
import { assertNameSafe, isNameSafe } from "./name-safe";
import type { Project } from "./project";

/** What a deployment is: an app, deployed to a stage. */
export type DeploymentIdentity = {
  app: string;
  stage: string;
};

/** What the compiler builds: the infra entry, and the kinds of the files. */
export type Build = {
  /** Absolute path of the entry file. */
  entryPoint: string;
  /** The globs of the config's `files`. */
  files: ModuleGlobs;
};

/** A deployment identity with what it deploys. */
export type Deployment = DeploymentIdentity &
  Build &
  Partial<Pick<NotationConfig, "state">> & {
    /** Declarations supplied directly by a front end that has already built the app. */
    declare?: () => Promise<void>;
  };

/** The key of a deployment's state: `<app>:<stage>`. */
export function resolveDeploymentId(identity: DeploymentIdentity): string {
  assertNameSafe(identity.app, "app");
  assertNameSafe(identity.stage, "stage");
  return `${identity.app}:${identity.stage}`;
}

/**
 * Reads a state key back into its app and stage. Returns `undefined` for a
 * key that is not `<app>:<stage>`, such as the entry path that keyed state
 * before stages existed.
 */
export function parseDeploymentId(
  deploymentId: string,
): DeploymentIdentity | undefined {
  const [app, stage, ...rest] = deploymentId.split(":");
  if (rest.length > 0 || !isNameSafe(app) || !isNameSafe(stage)) {
    return undefined;
  }
  return { app, stage };
}

/** Resolves the config's entry to the absolute path of the entry file. */
export function resolveEntryPoint(project: Project): string {
  const entryPoint = fromProjectRoot(project.config.entry);
  if (!fs.existsSync(entryPoint)) {
    throw new Error(
      `Entry file not found: ${entryPoint}, the entry in ${path.basename(configPath())}`,
    );
  }
  return entryPoint;
}

/** Resolves the config's entry and file globs. */
export function resolveBuild(project: Project): Build {
  return {
    entryPoint: resolveEntryPoint(project),
    files: resolveModuleGlobs(project.config),
  };
}

export type ResolveDeploymentOptions = {
  stage?: string;
};

/**
 * Resolves the identity of the app's deployment to a stage. The stage falls
 * back to the config's `defaultStage`. The entry file does not have to exist,
 * so commands that only read state still work after the file is deleted.
 */
export function resolveDeploymentIdentity(
  project: Project,
  opts: ResolveDeploymentOptions = {},
): DeploymentIdentity {
  const { config } = project;
  const stage = opts.stage ?? config.defaultStage;
  if (stage === undefined) {
    throw new Error(
      `No stage given. Pass --stage, or set defaultStage in ${path.basename(configPath())}`,
    );
  }
  assertNameSafe(stage, "stage");
  return { app: config.app, stage };
}

/**
 * Resolves the app's deployment to a stage, as `resolveDeploymentIdentity`
 * does, and adds what `resolveBuild` resolves.
 */
export function resolveDeployment(
  project: Project,
  opts: ResolveDeploymentOptions = {},
): Deployment {
  const identity = resolveDeploymentIdentity(project, opts);
  return {
    ...identity,
    ...resolveBuild(project),
    state: project.config.state,
  };
}
