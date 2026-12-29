import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { pathToFileURL } from "node:url";
import {
  createResourceRegistry,
  createResourceRegistryFromResources,
  mergeResourceRegistries,
  resolveResourceClass,
  type AwsSession,
  type ProviderLoadFailedEvent,
  type ReconcilerEventEmitter,
  type ResourceRegistry,
} from "@notation/reconciler";
import type { DurableStep } from "@notation/reconciler/durable";
import { isResourceClass, type ResourceClass } from "@notation/resource";
import type { StateBackend, StateNode } from "@notation/state";
import type { BaseResource } from "src/orchestrator/resource";
import { projectRoot } from "src/utils/paths";

export {
  createResourceRegistry,
  mergeResourceRegistries,
  resolveResourceClass,
  type ResourceRegistry,
};

export function createResourceRegistryFromGraph(
  resources: BaseResource[],
): ResourceRegistry {
  return createResourceRegistryFromResources(resources);
}

// Records whose type is in code use the class from code, and a source's
// record needs no class, so only the other records need their package loaded.
export function stateProviderPackages(
  nodes: Pick<StateNode, "id" | "type" | "provider" | "kind">[],
  resources: Pick<BaseResource, "type">[] = [],
): string[] {
  const typesInCode = new Set<string>(resources.map((r) => r.type));
  const packages = new Set<string>();
  for (const node of nodes) {
    if (typeof node.provider !== "string") {
      throw new Error(
        `The state record of ${node.id} has no provider package. An earlier ` +
          `version of Notation wrote it, and this version does not support ` +
          `its state. Destroy the stack with the earlier version, then ` +
          `deploy it with this one.`,
      );
    }
    if (node.kind === "credential-source") continue;
    if (!typesInCode.has(node.type)) packages.add(node.provider);
  }
  return [...packages].sort();
}

// Packages are resolved from the project, because core does not depend on
// them. Under pnpm, a provider package is often a dependency of a dependency
// and is not linked into the project's node_modules, so the dependency tree is
// searched as well.
export async function loadProviderRegistry(
  packages: string[],
  root: string = projectRoot(),
): Promise<{
  registry: ResourceRegistry;
  failures: ProviderLoadFailedEvent[];
}> {
  const load = providerLoader(root);
  const classes: ResourceClass<any, any, any>[] = [];
  const failures: ProviderLoadFailedEvent[] = [];
  const fail = (provider: string, errorMessage: string) =>
    failures.push({
      level: "warn",
      event: "reconciler.provider.load-failed",
      provider,
      errorMessage,
    });
  for (const name of packages) {
    let found: ResourceClass<any, any, any>[];
    try {
      found = resourceClassesIn(await load(name));
    } catch (error) {
      fail(name, errorMessage(error));
      continue;
    }
    // A class that another provider declares is left out, so that each type is
    // loaded from the provider its state record names.
    found = found.filter((Resource) => Resource.provider === name);
    if (found.length === 0) {
      fail(
        name,
        `${name} exports no resource classes that declare it as their provider`,
      );
      continue;
    }
    classes.push(...found);
  }
  return { registry: createResourceRegistry(classes), failures };
}

/** A stateless wrapper can live in a different export from the class
 * that owns the resource type. Both are installed by the app. */
export function projectProvider(name: string) {
  return providerLoader(projectRoot())(name);
}

/**
 * The account and region that the project's AWS package calls. Core doesn't
 * depend on that package, so it is loaded only for a stage with AWS.
 */
export async function projectAwsSession(): Promise<AwsSession> {
  const { region, getAwsAccountId } = await projectProvider(
    "@notation/aws/resources",
  );
  if (!region || !getAwsAccountId) {
    throw new Error(
      "This version of @notation/aws can't tell which AWS account and region it uses. Update @notation/aws to the version of the CLI.",
    );
  }
  return { region, accountId: getAwsAccountId };
}

/**
 * Makes the project's AWS package refuse every account except the one that
 * Blood checked. The classes look up the credentials again in this process,
 * and a profile can give them another account by then. A Blood app can use AWS
 * without this package.
 */
export async function expectProjectAwsAccount(accountId: string) {
  let aws;
  try {
    aws = await projectProvider("@notation/aws/resources");
  } catch (error) {
    if (error instanceof Error && isNotFound(error.cause)) return;
    throw error;
  }
  const { expectAwsAccount } = aws;
  if (!expectAwsAccount) {
    throw new Error(
      "This version of @notation/aws can't stay in the AWS account that was checked. Update @notation/aws to the version of the CLI.",
    );
  }
  expectAwsAccount(accountId);
}

function providerLoader(root: string) {
  const require = createRequire(path.join(root, "package.json"));
  const dirs = cachedDependencyDirs(root);
  return async (name: string) => {
    // Reject paths and builtins so that a record can't import an arbitrary file.
    if (!packageSpecifier.test(name)) {
      throw new Error(`${name} is not a package name or subpath`);
    }
    let entry: string;
    try {
      entry = resolvePackage(require, name, dirs);
    } catch (error) {
      throw new Error(
        `Could not resolve ${name} from ${root} or its dependencies: ` +
          errorMessage(error),
        { cause: error },
      );
    }
    if (!path.isAbsolute(entry)) {
      throw new Error(`${name} is not an installed package`);
    }
    return import(pathToFileURL(entry).href);
  };
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

// Tries the project root, then the dependency tree. MODULE_NOT_FOUND means
// try the next directory. Any other error means the package was found but
// can't be loaded, so it is thrown.
function resolvePackage(
  require: NodeJS.Require,
  name: string,
  dependencyDirs: () => Iterable<string>,
): string {
  let notFound: unknown;
  try {
    return require.resolve(name);
  } catch (error) {
    if (!isNotFound(error)) throw error;
    notFound = error;
  }
  for (const dir of dependencyDirs()) {
    try {
      return require.resolve(name, { paths: [dir] });
    } catch (error) {
      if (!isNotFound(error)) throw error;
    }
  }
  throw notFound;
}

// A package name, with an optional subpath such as @notation/aws/resources.
// Each segment is limited to word characters, "." "~" and "-", and does not
// start with a dot, so that state can't name a path.
const segment = "[\\w~-][\\w.~-]*";
const packageSpecifier = new RegExp(`^@?${segment}(/${segment})*$`);

// Reads the resource classes among the exports and among the values of each
// exported namespace. import() of a CommonJS module puts its exports under
// default, so default is read as well as the module.
function resourceClassesIn(module: Record<string, unknown>) {
  return [module, module.default]
    .filter(isObject)
    .flatMap((root) => Object.values(root))
    .flatMap((value) => (isObject(value) ? Object.values(value) : [value]))
    .filter(isResourceClass);
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

// Shares one walk of the tree between the packages of one load.
function cachedDependencyDirs(root: string): () => Iterable<string> {
  const found: string[] = [];
  const walk = dependencyDirs(root);
  return function* () {
    yield* found;
    for (const dir of walk) {
      found.push(dir);
      yield dir;
    }
  };
}

function isNotFound(error: unknown): boolean {
  return (error as { code?: string } | undefined)?.code === "MODULE_NOT_FOUND";
}

// Real paths are used because pnpm puts a package's dependencies next to its
// real path, not next to its symlink. Dev dependencies are followed for the
// project only.
function* dependencyDirs(root: string): Generator<string> {
  const project = manifestDir(root);
  if (!project) return;
  const seen = new Set<string>();
  const pending = [project];
  for (let dir = pending.shift(); dir; dir = pending.shift()) {
    for (const name of dependencyNames(dir, dir === project)) {
      const found = findPackageDir(dir, name);
      if (!found || seen.has(found)) continue;
      seen.add(found);
      yield found;
      pending.push(found);
    }
  }
}

function dependencyNames(dir: string, includeDev: boolean): string[] {
  let manifest: Record<string, Record<string, string> | undefined>;
  try {
    manifest = JSON.parse(
      fs.readFileSync(path.join(dir, "package.json"), "utf8"),
    );
  } catch {
    return [];
  }
  return Object.keys({
    ...manifest.dependencies,
    ...manifest.optionalDependencies,
    ...(includeDev ? manifest.devDependencies : {}),
  });
}

// The project root is where notation.config.ts is. The package.json can be in
// a parent directory.
function manifestDir(root: string): string | undefined {
  for (let dir = root; ; dir = path.dirname(dir)) {
    if (fs.existsSync(path.join(dir, "package.json"))) return dir;
    if (path.dirname(dir) === dir) return undefined;
  }
}

function findPackageDir(from: string, name: string): string | undefined {
  for (let dir = from; ; dir = path.dirname(dir)) {
    try {
      return fs.realpathSync(
        path.join(dir, "node_modules", ...name.split("/")),
      );
    } catch {
      if (path.dirname(dir) === dir) return undefined;
    }
  }
}

export async function loadPlanProviderRegistry(
  state: StateBackend,
  resources: BaseResource[],
  emit: ReconcilerEventEmitter,
): Promise<ResourceRegistry> {
  const { registry, failures } = await loadProviderRegistry(
    stateProviderPackages(await state.values(), resources),
  );
  for (const failure of failures)
    await emit({ ...failure, at: new Date().toISOString() });
  return registry;
}

export async function* loadStateProviderRegistry(
  step: DurableStep,
  state: StateBackend,
  resources: BaseResource[],
  emit: ReconcilerEventEmitter,
): AsyncGenerator<any, ResourceRegistry, any> {
  // A step, so that a redelivery loads the same packages after the execution
  // has deleted some of the records.
  const packages = yield* step.run("notation:providers", async () =>
    stateProviderPackages(await state.values(), resources),
  );
  // Classes can't be journaled, so a redelivery imports the packages again.
  // The warnings are steps, so a redelivery does not repeat them.
  const { registry, failures } = await loadProviderRegistry(packages);
  for (const failure of failures) {
    yield* step.run(
      `notation:providers:${encodeURIComponent(failure.provider)}:emit`,
      () => emit({ ...failure, at: new Date().toISOString() }),
    );
  }
  return registry;
}
