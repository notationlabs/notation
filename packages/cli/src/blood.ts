import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { readFile, rename } from "node:fs/promises";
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
  contributions?: Fields[];
  build?: { inputs: Fields };
};

type Manifest = {
  app: string;
  stage: string;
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
  const { app, state } = manifest;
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
    state: state
      ? {
          url: stateOrigin(state.url),
          token: new sources.Env("state-token", {
            config: { key: state.token_env },
          }).credentials.value,
        }
      : "sqlite",
    declare: () => declareBloodGraph(manifest),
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

type Lookup = (id: string) => BaseResource;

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
      if (value.$state) return resource["~state"].outputRef(ref.name);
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

async function declareBloodGraph(manifest: Manifest) {
  const nodes = new Map(manifest.resources.map((node) => [node.id, node]));
  if (nodes.size !== manifest.resources.length) {
    throw new Error("Duplicate resource IDs");
  }
  const providers = new Set<string>();
  for (const { type } of nodes.values()) {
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
  const declared = new Map<string, BaseResource>();
  const visiting = new Set<string>();

  function lookup(id: string): BaseResource {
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
    const resource = make(node);
    if (resource.id !== id) {
      throw new Error(`Expected ${id}, got ${resource.id}`);
    }
    resource.group = node.group ?? null;
    visiting.delete(id);
    declared.set(id, resource);
    return resource;
  }

  function make(node: Declaration): BaseResource {
    const { type, id, params } = node;
    if (type === "build/bundle/Bundle") {
      return bundle((node.build?.inputs ?? params) as BundleOptions);
    }
    if (type === "std/fs/Zip" && bootstraps.has(id)) {
      return bootstrapZip(id, bootstraps.get(id)!);
    }
    const Resource = registry.get(type);
    if (!Resource) throw new Error(`No installed provider exports ${type}`);
    const dependencies: Record<string, BaseResource> = {};
    const config = { ...params };
    for (const [name, field] of Object.entries(dependencyFields[type] ?? {})) {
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
    return new Resource(id, {
      config: input(config, lookup) as Fields,
      dependencies,
    });
  }

  for (const { id } of nodes.values()) lookup(id);
  // Only contributions can refer back to the resource that contributed them.
  for (const node of nodes.values()) {
    const resource = lookup(node.id);
    for (const dependency of node.dependsOn) {
      resource.dependOn(lookup(dependency));
    }
    for (const part of node.contributions ?? []) {
      resource.contribute(input(part, lookup) as Fields);
    }
  }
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
