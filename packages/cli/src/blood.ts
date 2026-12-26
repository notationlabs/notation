import { execFile } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { readFile, rename } from "node:fs/promises";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";
import { bundle, type BundleOptions } from "@notation/build/resources";
import {
  fromProjectRoot,
  loadProviderRegistry,
  resolveDeploymentId,
  setConfigFile,
  stateOrigin,
  type Deployment,
} from "@notation/core";
import {
  text,
  type BaseResource,
  type Input,
  type ResourceGroupRef,
  type ResourceType,
  type StatelessResource,
} from "@notation/resource";
import { fs } from "@notation/std/resources";
import { sources } from "@notation/std/stateless";

type Fields = Record<string, unknown>;
type Declaration = {
  id: string;
  type: ResourceType;
  group?: ResourceGroupRef | null;
  params: Fields;
  dependsOn: string[];
  dependencies?: Record<string, string>;
  writer?: boolean;
  identity?: { name: string; owner: string };
  collected?: Record<string, { base?: unknown; parts: unknown[] }>;
  fixedDependencies?: string[];
  build?: { inputs: Fields };
};

type Manifest = {
  app: string;
  stage: string;
  stateless?: boolean;
  state?: { url: string; token_env: string } | null;
  resources: Declaration[];
  functions: { kind: string; resource: string; id: string }[];
};

/** Read one built package. No module or config file is generated on disk. */
export async function bloodDeployment(stage?: string): Promise<Deployment> {
  setConfigFile("notation.config.ts");
  const input: Buffer[] = [];
  for await (const chunk of process.stdin) {
    input.push(chunk);
  }
  const manifest: Manifest = JSON.parse(Buffer.concat(input).toString());
  const { app, state, stateless } = manifest;
  if (stateless && state) {
    throw new Error("A stateless app cannot use a shared store");
  }
  resolveDeploymentId(manifest);
  if (stage !== undefined && stage !== manifest.stage) {
    throw new Error("The Blood package was compiled for a different stage.");
  }
  if (
    !Array.isArray(manifest.resources) ||
    !Array.isArray(manifest.functions)
  ) {
    throw new Error("Expected resources and functions in the Blood manifest.");
  }
  return {
    app,
    stage: manifest.stage,
    entryPoint: fromProjectRoot("main.blood"),
    files: {},
    state: stateless
      ? false
      : state
        ? {
            url: stateOrigin(state.url),
            token: new sources.Env("state-token", {
              config: { key: state.token_env },
            }).credentials.value,
          }
        : "sqlite",
    declare: () =>
      stateless ? declareStateless(manifest) : declareBloodGraph(manifest),
  };
}

// The provider's deriveParams reads named dependencies. The corresponding
// Blood params already refer to the resource that supplies each one.
const dependencyFields: Record<string, Record<string, string>> = {
  "aws/lambda/LambdaFunction": { role: "Role", zipFile: "CodeFilePath" },
  "aws/lambda/LambdaFunctionConcurrency": { lambda: "FunctionName" },
  "aws/lambda/LambdaPermission": { lambda: "FunctionName" },
  "aws/lambda/LambdaRolePolicyAttachment": { role: "RoleName" },
  "aws/apiGateway/Stage": { api: "ApiId" },
  "aws/apiGateway/Authorizer": { api: "ApiId" },
  "aws/apiGateway/LambdaIntegration": {
    api: "ApiId",
    lambda: "IntegrationUri",
  },
  "aws/apiGateway/Route": {
    api: "ApiId",
    lambdaIntegration: "Target",
    auth: "AuthorizerId",
  },
  "cloudflare/containers/ContainerApplication": { script: "ScriptName" },
  "cloudflare/kv/KVValue": { namespace: "NamespaceId" },
  "cloudflare/kv/KVJsonValue": { namespace: "NamespaceId" },
  "cloudflare/r2/R2CustomDomain": { bucket: "BucketName" },
  "cloudflare/r2/R2PublicAccess": { bucket: "BucketName" },
  "cloudflare/r2/R2LifecycleRule": { bucket: "BucketName" },
  "cloudflare/secrets-store/SecretsStoreSecret": { store: "StoreId" },
  "cloudflare/workers/WorkerScript": { code: "CodeFilePath" },
  "cloudflare/workers/WorkerSubdomain": { script: "ScriptName" },
};

function isObject(value: unknown): value is Fields {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

function outputId(value: unknown): string | undefined {
  if (!isObject(value)) return;
  if (isObject(value.$output) && typeof value.$output.resource === "string") {
    return value.$output.resource;
  }
  if (Array.isArray(value.$text)) {
    return value.$text.map(outputId).find(Boolean);
  }
}

type Owner = Pick<BaseResource, "id" | "outputRef" | "credentials">;
type Lookup = (id: string) => Owner;

function input(value: unknown, lookup: Lookup): unknown {
  if (Array.isArray(value)) return value.map((item) => input(item, lookup));
  if (!isObject(value)) return value;
  if (Object.keys(value).length === 1) {
    const ref = value.$output ?? value.$credential ?? value.$state;
    if (
      isObject(ref) &&
      typeof ref.resource === "string" &&
      typeof ref.name === "string"
    ) {
      const resource = lookup(ref.resource);
      if (value.$state) {
        if (!("~state" in resource)) {
          throw new Error("Stateless deployments cannot use state refs");
        }
        return (resource as BaseResource)["~state"].outputRef(ref.name);
      }
      if (value.$credential) {
        const credentials: Fields = resource.credentials;
        if (!Object.hasOwn(credentials, ref.name)) {
          throw new Error(
            `${ref.resource} has no credential named ${ref.name}`,
          );
        }
        return credentials[ref.name];
      }
      return resource.outputRef(ref.name);
    }
    if (Array.isArray(value.$text)) {
      return value.$text.reduce(
        (prefix: Input<string>, part) =>
          text`${prefix}${input(part, lookup) as Input<string | number>}`,
        "",
      );
    }
  }
  return Object.fromEntries(
    Object.entries(value).map(([name, item]) => [name, input(item, lookup)]),
  );
}

function collect<T extends Owner>(
  manifest: Manifest,
  make: (node: Declaration, lookup: (id: string) => T) => T,
) {
  const nodes = new Map(manifest.resources.map((node) => [node.id, node]));
  if (nodes.size !== manifest.resources.length) {
    throw new Error("Duplicate resource IDs");
  }
  const declared = new Map<string, T>();
  const visiting = new Set<string>();
  function lookup(id: string): T {
    const previous = declared.get(id);
    if (previous) return previous;
    const node = nodes.get(id);
    if (!node) throw new Error(`No declaration for ${id}`);
    if (visiting.has(id)) {
      throw new Error(
        `Cyclic config at ${id}. Use a contribution for the cyclic reference.`,
      );
    }
    visiting.add(id);
    const resource = make(node, lookup);
    if (resource.id !== id) {
      throw new Error(`Expected ${id}, got ${resource.id}`);
    }
    visiting.delete(id);
    declared.set(id, resource);
    return resource;
  }
  for (const { id } of nodes.values()) lookup(id);
  return lookup;
}

function options<T extends Owner>(
  node: Declaration,
  lookup: (id: string) => T,
) {
  const dependencies: Record<string, T> = {};
  const config = { ...node.params };
  for (const [name, field] of Object.entries(
    dependencyFields[node.type] ?? {},
  )) {
    const target = outputId(config[field]);
    if (target) {
      dependencies[name] = lookup(target);
      // deriveParams fills this field from the dependency's current output.
      delete config[field];
    }
  }
  for (const [name, target] of Object.entries(node.dependencies ?? {})) {
    dependencies[name] = lookup(target);
  }
  if (node.type.startsWith("cloudflare/")) delete config.AccountId;
  if (node.type === "cloudflare/containers/ContainerImage") {
    delete config.Tag;
  }
  if (
    node.type === "cloudflare/containers/ContainerApplication" &&
    dependencies.script
  ) {
    delete config.ClassName;
  }
  if (node.type === "cloudflare/workers/WorkerScript" && dependencies.code) {
    delete config.MainModule;
    delete config.CodeSha256;
  }
  return { config, dependencies };
}

async function declareBloodGraph(manifest: Manifest) {
  const providers = new Set<string>();
  for (const { type } of manifest.resources) {
    const [provider] = type.split("/");
    if (provider !== "build") {
      providers.add(`@notation/${provider}/resources`);
    }
  }
  const { registry, failures } = await loadProviderRegistry([...providers]);
  if (failures.length) {
    throw new Error(failures.map((failure) => failure.errorMessage).join("\n"));
  }
  const bootstraps = new Map(
    manifest.functions
      .filter((fn) => fn.kind === "Lambda")
      .map((fn) => [`${fn.resource}:zip`, fn.id]),
  );
  const lookup = collect<BaseResource>(manifest, (node, lookup) => {
    const { type, id, params } = node;
    if (type === "build/bundle/Bundle") {
      return bundle((node.build?.inputs ?? params) as BundleOptions);
    }
    if (type === "std/fs/Zip" && bootstraps.has(id)) {
      return bootstrapZip(id, bootstraps.get(id)!);
    }
    const Resource = registry.get(type);
    if (!Resource) throw new Error(`No installed provider exports ${type}`);
    const { config, dependencies } = options(node, lookup);
    for (const [field, values] of Object.entries(node.collected ?? {})) {
      if (values.base === undefined) delete config[field];
      else config[field] = values.base;
    }
    return new Resource(id, {
      config: input(config, lookup) as Fields,
      dependencies,
    });
  });

  // Only contributions can refer back to the resource that contributed them.
  for (const node of manifest.resources) {
    const resource = lookup(node.id);
    resource.group = node.group ?? null;
    for (const dependency of node.fixedDependencies ?? node.dependsOn) {
      resource.dependOn(lookup(dependency));
    }
    for (const [key, field] of Object.entries(node.collected ?? {})) {
      for (const part of field.parts) {
        resource.contribute({ [key]: input(part, lookup) });
      }
    }
  }
}

type Driver = StatelessResource<BaseResource>;
type Constructor = new (id: string, options: Fields) => Driver;

// Stateless wrappers share the resource type of the underlying class. A
// secret writer wraps the very same source as its read-only counterpart.
const drivers: Record<string, [string, string, string?]> = {
  "std/fs/File": ["fs", "File"],
  "std/sources/Env": ["sources", "Env"],
  "std/sources/Dotenv": ["sources", "Dotenv", "Dotenv"],
  "1password/secrets/OnePasswordSecret": ["sources", "Field", "ApiCredential"],
  "infisical/secrets/InfisicalSecret": ["sources", "Secret", "Secret"],
  "cloudflare/kv/KVNamespace": ["kv", "KVNamespace"],
  "cloudflare/kv/KVValue": ["kv", "KVValue"],
  "cloudflare/workers/WorkerScript": ["workers", "WorkerScript"],
  "cloudflare/workers/WorkerSubdomain": ["workers", "WorkerSubdomain"],
};

async function declareStateless(manifest: Manifest) {
  const require = createRequire(fromProjectRoot("package.json"));
  const classes = new Map<string, Constructor>();
  for (const node of manifest.resources) {
    const entry = drivers[node.type];
    if (!entry || (node.writer && !entry[2])) {
      throw new Error(`No stateless provider for ${node.id} (${node.type})`);
    }
    const [namespace, name, writer] = entry;
    const packageName = `@notation/${node.type.split("/")[0]}/stateless`;
    const provider = await import(
      pathToFileURL(require.resolve(packageName)).href
    );
    classes.set(
      node.id,
      node.writer ? provider.secrets[writer!] : provider[namespace][name],
    );
  }
  collect<Driver>(manifest, (node, lookup) => {
    const Driver = classes.get(node.id)!;
    const { config, dependencies } = options(node, lookup);
    if (node.type === "std/fs/File") delete config.sourceSha256;
    if (node.type === "cloudflare/workers/WorkerScript") {
      if (!node.identity) throw new Error(`${node.id} needs a name and owner`);
      if (
        Array.isArray(config.BoundDurableObjects) &&
        config.BoundDurableObjects.length === 0
      ) {
        delete config.BoundDurableObjects;
      }
    }
    const fields = input(config, lookup) as Fields;
    if (
      node.writer &&
      isObject(fields.initialValue) &&
      "$random" in fields.initialValue
    ) {
      const size = fields.initialValue.$random;
      if (typeof size !== "number" || !Number.isSafeInteger(size) || size < 1) {
        throw new Error(`${node.id} needs a positive number of random bytes`);
      }
      fields.initialValue = () => randomBytes(size).toString("base64url");
    }
    return new Driver(node.id, {
      ...node.identity,
      config: fields,
      dependencies,
    });
  });
}

const run = promisify(execFile);

/** The Lambda runtime needs an executable named bootstrap. Match the path,
 * mode and timestamp that the native file builder uses for the archive. */
function bootstrapZip(id: string, name: string): BaseResource {
  if (!/^[a-zA-Z0-9_-]+$/.test(name)) throw new Error("Invalid Lambda ID");
  const sourceFilePath = `.notation/build/${name}/bootstrap`;
  const filePath = `.notation/build/${name}.zip`;
  const archive = new fs.Zip(id, { config: { sourceFilePath } });
  const derive = archive.deriveParams.bind(archive);
  archive.deriveParams = async (options) => ({
    ...(await derive(options)),
    filePath,
  });
  const build = async (params: fs.ZipSchema["CreateParams"]) => {
    const hash = createHash("sha256")
      .update(await readFile(sourceFilePath))
      .digest("hex");
    if (
      hash !== params.sourceSha256 ||
      params.filePath !== filePath ||
      params.sourceFilePath !== sourceFilePath
    ) {
      throw new Error(`${sourceFilePath} changed since the plan.`);
    }
    await run("touch", ["-t", "198001010000", sourceFilePath]);
    const output = `${filePath}.${process.pid}.zip`;
    await run("zip", ["-X", "-q", "-j", output, sourceFilePath]);
    await rename(output, filePath);
  };
  archive.create = build;
  archive.update = async (_key, _patch, params) => build(params);
  return archive;
}
