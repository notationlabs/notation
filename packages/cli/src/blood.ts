import { execFile, execFileSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import {
  chmod,
  mkdir,
  mkdtemp,
  readFile,
  rename,
  rm,
  writeFile,
} from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import { pipeline } from "node:stream/promises";
import { promisify } from "node:util";
import { bundle, type BundleOptions } from "@notation/build/resources";
import {
  fromProjectRoot,
  loadProviderRegistry,
  projectProvider,
  resolveDeploymentId,
  setConfigFile,
  type Deployment,
} from "@notation/core";
import {
  all,
  isCredentialRef,
  isDerived,
  isOutputRef,
  StatelessSecret,
  text,
  type BaseResource,
  type Derived,
  type Input,
  type OutputRef,
  type ParamChecks,
  type ResourceGroupRef,
  type ResourceType,
  type StandardSchemaV1,
  type StatelessResource,
} from "@notation/resource";
import { fs } from "@notation/std/resources";
import { bloodState, type BloodState } from "./blood-state";

type Fields = Record<string, unknown>;
type Declaration = {
  id: string;
  type: ResourceType;
  provider?: string;
  driver?: string;
  group?: ResourceGroupRef | null;
  params: Fields;
  checks?: string[];
  dependsOn: string[];
  dependencies?: Record<string, string>;
  writer?: boolean;
  identity?: {
    name: string;
    owner: string;
    service?: string;
    expect?:
      | "Absent"
      | {
          Serving: {
            url: string;
            version: string;
            enabled: boolean;
            verify_only: boolean;
          };
        };
  };
  collected?: Record<string, { base?: unknown; parts: unknown[] }>;
  fixedDependencies?: string[];
  build?: { inputs: Fields };
};

export type Manifest = {
  app: string;
  stage: string;
  stateless?: boolean;
  state?: BloodState | null;
  resources: Declaration[];
  functions: { kind: string; resource: string; id: string }[];
};

/** Read one built package. No module or config file is generated on disk. */
export async function bloodDeployment(stage?: string): Promise<Deployment> {
  const input: Buffer[] = [];
  for await (const chunk of process.stdin) {
    input.push(chunk);
  }
  return fromBlood(JSON.parse(Buffer.concat(input).toString()), stage);
}

export async function fromBlood(
  manifest: Manifest,
  stage?: string,
): Promise<Deployment> {
  setConfigFile("package.blood");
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
    entryPoint: fromProjectRoot("package.blood"),
    files: {},
    state: stateless ? false : state ? await bloodState(state) : "sqlite",
    declare: () =>
      stateless ? declareStateless(manifest) : declareBloodGraph(manifest),
  };
}

function isObject(value: unknown): value is Fields {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

type Owner = Pick<BaseResource, "id" | "outputRef" | "credentials">;
type Lookup = (id: string) => Owner;

function derivable(value: unknown): OutputRef | Derived {
  if (isDerived(value) || (isOutputRef(value) && value.kind === "output")) {
    return value;
  }
  throw new Error("Expected an output or a derived value from Blood");
}

// Derived.map runs synchronously. Pass just the resolved argument to the
// declaration program, which holds the callback and its captured values.
function mapped(mapping: Fields, value: unknown, stage: string) {
  const result: unknown = JSON.parse(
    execFileSync(fromProjectRoot(".notation/build/infra.bin"), {
      env: { ...process.env, NOTATION_STAGE: stage, NOTATION_CHECK: "1" },
      input: JSON.stringify({
        id: "map",
        param: String(mapping.index),
        mapping,
        value: value === undefined ? null : value,
      }),
      encoding: "utf8",
      maxBuffer: 64 * 1024 * 1024,
    }),
  );
  if (
    !isObject(result) ||
    typeof result.problem !== "string" ||
    !("value" in result)
  ) {
    throw new Error("Missing result from the Blood map callback");
  }
  if (result.problem) throw new Error(result.problem);
  return result.value;
}

function input(value: unknown, lookup: Lookup, stage: string): unknown {
  if (Array.isArray(value)) {
    return value.map((item) => input(item, lookup, stage));
  }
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
    if (isObject(value.$derived)) {
      const mapping = value.$derived;
      const source = input(mapping.input, lookup, stage);
      if (Array.isArray(source) && mapping.index === undefined) {
        return all(source.map(derivable));
      }
      if (!Number.isSafeInteger(mapping.index)) {
        throw new Error("Missing map callback index in the Blood manifest");
      }
      return derivable(source).map((item) => mapped(mapping, item, stage));
    }
    if (Array.isArray(value.$text)) {
      return value.$text.reduce(
        (prefix: Input<string>, part) =>
          text`${prefix}${input(part, lookup, stage) as Input<string | number>}`,
        "",
      );
    }
  }
  return Object.fromEntries(
    Object.entries(value).map(([name, item]) => [
      name,
      input(item, lookup, stage),
    ]),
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
  const dependencies = Object.fromEntries(
    Object.entries(node.dependencies ?? {}).map(([name, target]) => [
      name,
      lookup(target),
    ]),
  );
  const config = { ...node.params };
  return { config, dependencies };
}

/** Use the declaring program's decoder after the provider merges contributions.
 * The schema stays in the app and the value travels on stdin. */
function bloodChecks(node: Declaration, stage: string): ParamChecks {
  const checks: Record<string, StandardSchemaV1> = {};
  for (const param of node.checks ?? []) {
    checks[param] = {
      "~standard": {
        version: 1,
        vendor: "notation",
        async validate(value) {
          const input = JSON.stringify({ id: node.id, param, value });
          const pending = run(fromProjectRoot(".notation/build/infra.bin"), {
            env: { ...process.env, NOTATION_STAGE: stage, NOTATION_CHECK: "1" },
          });
          const [{ stdout }] = await Promise.all([
            pending,
            pipeline([input], pending.child.stdin!),
          ]);
          const reply: unknown = JSON.parse(stdout);
          if (!isObject(reply) || typeof reply.problem !== "string") {
            throw new Error(`No result for the check of ${node.id}.${param}`);
          }
          return reply.problem
            ? { issues: [{ message: reply.problem }] }
            : { value };
        },
      },
    };
  }
  return checks;
}

async function declareBloodGraph(manifest: Manifest) {
  const providers = new Set<string>();
  for (const { id, type, provider, driver } of manifest.resources) {
    if (driver) throw new Error(`${id} requires a stateless app`);
    if (type !== "build/bundle/Bundle") {
      providers.add(provider ?? `@notation/${type.split("/")[0]}/resources`);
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
    if (type === "std/fs/Zip") {
      const name = bootstraps.get(id);
      if (name !== undefined) {
        if (!/^[a-zA-Z0-9_-]+$/.test(name)) {
          throw new Error(
            `Archive '${id}' uses invalid Lambda ID '${name}'. Use letters, digits, underscores or hyphens.`,
          );
        }
        return bloodZip(
          id,
          `.notation/build/${name}/bootstrap`,
          `.notation/build/${name}.zip`,
        );
      }
      if (typeof params.sourceFilePath !== "string") {
        throw new Error(
          `Archive '${id}' has no input file. Set sourceFilePath to a single file.`,
        );
      }
      return bloodZip(id, params.sourceFilePath);
    }
    const Resource = registry.get(type);
    if (!Resource) throw new Error(`No installed provider exports ${type}`);
    if (node.provider && Resource.provider !== node.provider) {
      throw new Error(`${node.provider} does not supply ${type}`);
    }
    const { config, dependencies } = options(node, lookup);
    return new Resource(id, {
      config: input(config, lookup, manifest.stage) as Fields,
      dependencies,
      ...(node.checks?.length && { checks: bloodChecks(node, manifest.stage) }),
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
        resource.contribute({ [key]: input(part, lookup, manifest.stage) });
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

function generateKey(id: string, spec: unknown) {
  const size = isObject(spec) && spec.$random;
  if (typeof size !== "number" || !Number.isSafeInteger(size) || size < 1) {
    throw new Error(`${id} needs a positive number of random bytes`);
  }
  return () => randomBytes(size).toString("base64url");
}

async function statelessClass(node: Declaration): Promise<Constructor> {
  let packageName: string;
  let path: string[];
  if (node.provider || node.driver) {
    if (!node.provider || !node.driver) {
      throw new Error(
        `${node.id} requires both a provider package and a stateless driver`,
      );
    }
    packageName = node.provider;
    path = node.driver.split(".");
  } else {
    const entry = drivers[node.type];
    if (!entry || (node.writer && !entry[2])) {
      throw new Error(`No stateless provider for ${node.id} (${node.type})`);
    }
    const [namespace, name, writer] = entry;
    packageName = `@notation/${node.type.split("/")[0]}/stateless`;
    path = node.writer ? ["secrets", writer!] : [namespace, name];
  }
  let driver: unknown = await projectProvider(packageName);
  for (const part of path) {
    driver =
      part && isObject(driver) && Object.hasOwn(driver, part)
        ? driver[part]
        : undefined;
  }
  if (typeof driver !== "function") {
    throw new Error(
      `${packageName} has no stateless driver ${path.join(".")} for ${node.id}`,
    );
  }
  return driver as Constructor;
}

async function declareStateless(manifest: Manifest) {
  const classes = new Map<string, Constructor>();
  for (const node of manifest.resources) {
    classes.set(node.id, await statelessClass(node));
  }
  collect<Driver>(manifest, (node, lookup) => {
    if (node.checks?.length) {
      throw new Error(`Stateless resources cannot have checks (${node.id})`);
    }
    const Driver = classes.get(node.id)!;
    const { config, dependencies } = options(node, lookup);
    if (node.type === "cloudflare/workers/WorkerScript") {
      if (!node.identity) throw new Error(`${node.id} needs a name and owner`);
      if (
        Array.isArray(config.BoundDurableObjects) &&
        config.BoundDurableObjects.length === 0
      ) {
        delete config.BoundDurableObjects;
      }
    }
    const fields = input(config, lookup, manifest.stage) as Fields;
    if (
      node.type === "cloudflare/workers/WorkerScript" &&
      isObject(fields.Secrets)
    ) {
      for (const [name, binding] of Object.entries(fields.Secrets)) {
        if (!isObject(binding) || !("initialValue" in binding)) continue;
        const ref = binding.secret;
        const writer = isCredentialRef(ref) && lookup(ref.resource.id);
        if (!(writer instanceof StatelessSecret)) {
          throw new Error(`${node.id}.${name} needs a deferred secret writer`);
        }
        binding.secret = writer;
        binding.initialValue = generateKey(name, binding.initialValue);
      }
    }
    if (
      node.writer &&
      isObject(fields.initialValue) &&
      "$random" in fields.initialValue
    ) {
      fields.initialValue = generateKey(node.id, fields.initialValue);
    }
    const { expect, ...identity } = node.identity ?? {};
    const version = expect && expect !== "Absent" && expect.Serving;
    const resource = new Driver(node.id, {
      ...identity,
      ...(expect && {
        expect: version
          ? {
              url: version.url,
              version: version.version,
              enabled: version.enabled,
              verifyOnly: version.verify_only,
            }
          : null,
      }),
      config: fields,
      dependencies,
    });
    if (resource.type !== node.type) {
      throw new Error(
        `${node.id} expected ${node.type}, but its stateless driver supplies ${resource.type}`,
      );
    }
    return resource;
  });
}

const run = promisify(execFile);

/** Matches the native packager so an engine switch keeps the Lambda hash. */
function bloodZip(
  id: string,
  sourceFilePath: string,
  bootstrap?: string,
): BaseResource {
  const filePath = bootstrap ?? `${sourceFilePath}.zip`;
  const archive = new fs.Zip(id, { config: { sourceFilePath } });
  const derive = archive.deriveParams.bind(archive);
  archive.deriveParams = async (options) => ({
    ...(await derive(options)),
    filePath,
  });
  const build = async (params: fs.ZipSchema["CreateParams"]) => {
    const bytes = await readFile(sourceFilePath).catch((cause) => {
      throw new Error(
        `Archive '${filePath}' could not read '${sourceFilePath}'. Check the path and read permissions.`,
        { cause },
      );
    });
    if (
      createHash("sha256").update(bytes).digest("hex") !==
        params.sourceSha256 ||
      params.filePath !== filePath ||
      params.sourceFilePath !== sourceFilePath
    ) {
      throw new Error(
        `The input or output of archive '${filePath}' changed since the plan. Check '${sourceFilePath}' and start a new deploy.`,
      );
    }
    const folder = await mkdtemp(resolve(dirname(filePath), ".notation-zip."));
    try {
      const input = join(folder, "input", basename(sourceFilePath));
      await mkdir(dirname(input));
      await writeFile(input, bytes);
      await chmod(input, bootstrap ? 0o755 : 0o644);
      await run("touch", ["-t", "198001010000", input]);
      const output = join(folder, "out.zip");
      await run("zip", ["-X", "-q", "-j", output, input]);
      await rename(output, filePath);
    } catch (cause) {
      throw new Error(
        `Could not package '${sourceFilePath}' into '${filePath}'. Check that touch and zip are on PATH and the output directory is writable.`,
        { cause },
      );
    } finally {
      await rm(folder, { recursive: true, force: true });
    }
  };
  archive.create = build;
  archive.update = async (_key, _patch, params) => build(params);
  return archive;
}
