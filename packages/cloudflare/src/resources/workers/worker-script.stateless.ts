import { createHash, randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { matchError } from "@notation/blueprints-core";
import { stateToken } from "@notation/core/config";
import { CloudflareError } from "@notation/blueprints-cloudflare";
import {
  errorsOf,
  mapToStandardCreateError,
  mapToStandardError,
} from "src/api/errors";
import {
  ResourceCreationUnknownError,
  ResourceOperationPendingError,
  stateless,
  StatelessSecret,
  type CredentialRef,
  type StatelessDeployContext,
  isCredentialMarker,
  isCredentialRef,
  validateParams,
} from "@notation/resource";
import { setEntry } from "@notation/utils";
import { bindingSchema, workers } from "src/api/workers";
import * as v from "valibot";
import { assertWorkerId } from "src/id";
import { accountId } from "src/api/client";
import { subdomainOutput } from "./worker-subdomain";
import {
  createWorker,
  durableObjectExports,
  editWorkerSettings,
  getDeployedVersion,
  publishWorkerVersion,
  readLogSettings,
  readWorker,
  secretBindings,
  sortedFlags,
  versionRequest,
  versionModules,
  WorkerScript,
  type WorkerScriptInstance,
  type WorkerScriptSchema,
} from "src/resources/workers/worker-script";
import {
  latestDeployment,
  versionForUpdate,
} from "src/resources/workers/worker-script.shared";

type Params = WorkerScriptSchema["CreateParams"];

async function servingVersion(params: WorkerScriptSchema["Key"]) {
  const live = await latestDeployment(params).catch((error) => {
    if (matchError(error, workers.listDeployments)?.code === "10007") {
      throw new ResourceOperationPendingError(
        "Waiting for Worker deployments",
        { retryAfterMs: 1000 },
      );
    }
    throw mapToStandardError(error);
  });

  return versionForUpdate(params, live);
}

function listVersions(params: WorkerScriptSchema["Key"]) {
  return workers
    .listVersions({
      account_id: params.AccountId,
      worker_id: params.ScriptName,
    })
    .catch((error) => {
      if (
        error instanceof CloudflareError &&
        error.status === 404 &&
        errorsOf(error.body).some((e) => e.code === 10007)
      ) {
        throw new ResourceOperationPendingError("Waiting for Worker versions", {
          retryAfterMs: 1000,
        });
      }
      throw mapToStandardError(error);
    });
}

async function observeWorkerVersion(params: Params) {
  const serving = await servingVersion(params);
  const versions = await listVersions(params);
  const newest = versions.result[0]?.id;

  if (!serving && !newest) return "empty" as const;

  if (!serving) {
    return { reason: `Cloudflare lists upload ${newest} but no deployment.` };
  }

  if (!newest) return "pending" as const;

  if (newest !== serving) {
    return {
      reason: `${serving} serves traffic but the newest upload is ${newest}. Check for a rollback or an undeployed upload before retrying.`,
    };
  }

  const version = await getDeployedVersion(
    params,
    serving,
    { since: Date.now(), tries: 0 },
    "modules",
  ).catch((error) => {
    if (!ResourceOperationPendingError.is(error) || error.throttled) {
      throw error;
    }
  });

  if (!version) return "pending" as const;

  if (version.id !== serving) throw new Error("Unexpected version");

  const modules = version.modules;
  if (
    !modules?.length ||
    !modules.some((item) => item.name === version.main_module) ||
    modules.some((item) => !item.content_base64 || !item.name) ||
    new Set(modules.map((item) => item.name)).size !== modules.length
  ) {
    throw new Error("Unexpected bundle");
  }

  // Cloudflare can return the modules in a different order from the upload.
  const expected = await versionModules(params);
  const current =
    version.main_module === params.MainModule &&
    modules.length === expected.length &&
    expected.every((part) =>
      modules.some(
        (item) =>
          item.name === part.name &&
          item.content_base64 === part.content_base64 &&
          (!item.content_type || item.content_type === part.content_type),
      ),
    ) &&
    version.compatibility_date === params.CompatibilityDate &&
    isDeepStrictEqual(
      sortedFlags(version.compatibility_flags ?? []),
      sortedFlags(params.CompatibilityFlags ?? []),
    );
  return { version, current };
}

type Initial = { ref: CredentialRef<string>; generate?: () => string };
function secretVersions(params: Params, initial: Map<string, Initial>) {
  const secrets = params.Secrets ?? {};

  return [...new Set([...Object.keys(secrets), ...initial.keys()])]
    .sort()
    .map((name) => {
      const binding = initial.get(name);
      const value: unknown = secrets[name];
      const marker = isCredentialMarker(value) ? value : undefined;
      if (!binding?.generate && !marker) {
        throw new Error(`Use a credential source for Secrets.${name}`);
      }
      const revision = binding ? "initial" : marker?.$credential.version;
      if (!revision)
        throw new Error(`Use a credential source for Secrets.${name}`);
      const version = createHash("sha256")
        .update(JSON.stringify([name, revision]))
        .digest("base64url");
      return { name, marker, version };
    });
}
type Secrets = ReturnType<typeof secretVersions>;
type Serving = Extract<
  Awaited<ReturnType<typeof observeWorkerVersion>>,
  { current: boolean }
>;
function checkBindings(params: Params, secrets: Secrets) {
  const bindings = params.Bindings ?? [];
  const names = bindings.map((b) => b.name);
  names.push(...secrets.map((s) => s.name));

  if (new Set(names).size !== names.length || names.some((n) => !n.trim())) {
    throw new Error("Invalid or duplicate binding name");
  }

  const hosted = params.DurableObjectNamespaces ?? [];
  const classes = new Set(hosted.map((h) => h.className));
  const bound = new Set<string>();

  for (const binding of bindings) {
    if (binding.type !== "durable_object_namespace") continue;

    if (binding.script_name) continue;

    if (!classes.has(binding.class_name)) {
      throw new Error(`Missing hosted class: ${binding.class_name}`);
    }

    bound.add(binding.class_name);
  }

  if (
    bound.size !== hosted.length ||
    hosted.some((h) => h.container) ||
    new Set(hosted.map((h) => h.id)).size !== hosted.length
  ) {
    throw new Error(
      "Each hosted class needs a binding and a unique id. Containers require state.",
    );
  }
}

function compare(live: Serving, params: Params, secrets: Secrets) {
  const { version } = live;
  const exports = durableObjectExports(
    params.DurableObjectNamespaces ?? [],
    [],
  );

  if (!isDeepStrictEqual(version.exports ?? {}, exports)) {
    throw new Error("Refusing to replace Durable Object exports");
  }

  const namespaces = new Map<string, string>();
  const bindings = new Map<string, unknown>();
  const present = new Set<string>();

  for (const binding of version.bindings ?? []) {
    if (
      binding.type === "secret_text" &&
      binding.name &&
      secrets.some((s) => s.name === binding.name) &&
      !present.has(binding.name)
    ) {
      present.add(binding.name);
      continue;
    }

    const parsed = v.safeParse(bindingSchema, binding);

    if (!parsed.success || bindings.has(parsed.output.name)) {
      throw new Error("Refusing to replace bindings that cannot be read");
    }

    const value = parsed.output;
    const observed = { ...binding };

    if (value.type === "service" && observed.environment === "production") {
      delete observed.environment;
    }

    if (value.type === "durable_object_namespace") delete observed.namespace_id;

    // Cloudflare returns the ID of a D1 database under both names.
    if (value.type === "d1" && observed.id === value.database_id) {
      delete observed.id;
    }

    if (!isDeepStrictEqual(observed, value)) {
      throw new Error(`Unsupported fields on binding ${value.name}`);
    }

    if (value.type === "durable_object_namespace" && !value.script_name) {
      const id = binding.namespace_id;

      if (
        !id ||
        !Object.hasOwn(exports, value.class_name) ||
        (namespaces.has(value.class_name) &&
          namespaces.get(value.class_name) !== id)
      ) {
        throw new Error("Unexpected Durable Object namespace");
      }

      namespaces.set(value.class_name, id);
    }

    bindings.set(value.name, value);
  }

  if (namespaces.size !== Object.keys(exports).length) {
    throw new Error("Refusing to replace bindings: missing namespace");
  }

  const desired = new Map((params.Bindings ?? []).map((b) => [b.name, b]));
  const versions = new Set(
    version.annotations?.["workers/message"]?.split(" "),
  );
  const inherit = new Map<string, string>();

  for (const secret of secrets) {
    if (present.has(secret.name) && versions.has(secret.version)) {
      inherit.set(secret.name, version.id);
    }
  }

  return {
    id: version.id,
    namespaces,
    current:
      live.current &&
      inherit.size === secrets.length &&
      isDeepStrictEqual(bindings, desired),
    inherit,
  };
}

async function readOwnedWorker(key: WorkerScriptSchema["Key"], owner: string) {
  if (!owner.trim()) throw new Error("Missing owner");
  const worker = await readWorker(key);
  if (!worker) return;
  if (
    !isDeepStrictEqual(
      worker.tags?.filter((t) => t.startsWith("notation:owner:")),
      [`notation:owner:${owner}`],
    )
  ) {
    throw new Error("Unowned Worker");
  }
  return worker;
}

type Policy = {
  service?: string;
  initial: Map<string, Initial>;
  expect?: {
    url: string;
    version: string;
    enabled: boolean;
    verifyOnly: boolean;
  } | null;
};
const policies = new WeakMap<object, Policy>();

const deploy = async (
  resource: WorkerScriptInstance,
  context: StatelessDeployContext,
  options: { name: string; owner: string },
) => {
  const { name, owner } = options;
  const { service, initial, expect } = policies.get(options)!;
  assertWorkerId("WorkerScript", name);

  const params = { ...(await resource.getParams()), ScriptName: name };
  await validateParams(resource, params, "deploy");
  const credentials = secretVersions(params, initial);
  checkBindings(params, credentials);
  const message = credentials.map((s) => s.version).join(" ");

  if (message.length > 1000) {
    throw new Error(
      "Secret versions exceed the 1000-byte Worker message limit",
    );
  }

  const settings = {
    Observability: params.Observability ?? { enabled: false as const },
    Logpush: params.Logpush ?? false,
    TailConsumers: params.TailConsumers ?? [],
  };
  const tag = `notation:owner:${owner}`;
  // A previous run may have published just before it stopped. Cloudflare
  // has taken up to 14.3 seconds to list a new deployment.
  const resumeAfter = Date.now() + 20_000;

  const owned = () => readOwnedWorker(params, owner);

  const exists = await context.until(owned);

  const matches = (worker: typeof exists) =>
    !!worker && isDeepStrictEqual(readLogSettings(worker, settings), settings);

  async function updateSettings() {
    if (exists && !matches(exists)) {
      await context.change("update", () => editWorkerSettings(params, params));
      await context.until(owned, matches);
    }
  }

  async function read(
    expected?:
      { id: string } | { tag: string; failure: ResourceCreationUnknownError },
  ) {
    if ((!exists || expected) && !(await owned())) {
      throw new ResourceOperationPendingError("Waiting for Worker", {
        retryAfterMs: 1000,
      });
    }

    const live = await observeWorkerVersion(params);
    if (
      live === "empty" &&
      exists &&
      service &&
      (!exists.tags?.includes(`notation:service:${service}`) ||
        exists.subdomain?.enabled)
    )
      throw new Error("Worker has no deployment or is outside this service");

    if (
      live === "empty" &&
      !expected &&
      (!exists || Date.now() >= resumeAfter)
    ) {
      return;
    }

    if (typeof live === "object" && live.version) {
      if (
        !expected ||
        ("id" in expected
          ? live.version.id === expected.id
          : live.version.annotations?.["workers/tag"] === expected.tag)
      ) {
        return compare(live, params, credentials);
      }
    }

    if (expected && "failure" in expected) {
      throw new ResourceOperationPendingError(
        `Could not confirm Worker publication: ${expected.failure.message}`,
        {
          retryAfterMs: 1000,
          cause: expected.failure,
        },
      );
    }
    throw new ResourceOperationPendingError(
      (typeof live === "object" && live.reason) ||
        "Waiting for serving version",
      { retryAfterMs: 1000 },
    );
  }

  const before = exists ? await context.until(read) : undefined;
  if (
    expect !== undefined &&
    (before?.id !== expect?.version ||
      (expect &&
        (!!exists?.subdomain?.enabled !== expect.enabled ||
          (await context.until(() => subdomainOutput(params))).Url !==
            expect.url)))
  )
    throw new Error("Worker deployment changed");
  if (before && [...initial.keys()].some((key) => !before.inherit.has(key))) {
    throw new Error("Refusing to replace existing Worker secrets");
  }
  if (expect?.verifyOnly) {
    if (!before?.current)
      throw new Error("Refusing to enable a different Worker version");
    return params;
  }

  if (before?.current) {
    await updateSettings();
    return params;
  }

  const secrets: Parameters<typeof versionRequest>[1]["secrets"] = [];

  for (const { name, marker } of credentials) {
    const versionId = before?.inherit.get(name);

    if (versionId) {
      secrets.push({
        type: "inherit",
        name,
        version_id: versionId,
      });
    } else if (marker) {
      const text = await context.credential(marker);

      if (typeof text !== "string" || !text.trim()) {
        throw new Error(`Missing value for secret ${name}`);
      }

      secrets.push(...secretBindings({ [name]: text }));
    }
  }

  await updateSettings();

  if (!exists) {
    const tags = service ? [tag, `notation:service:${service}`] : [tag];

    const failure = await context.change("create", async () => {
      try {
        await createWorker(params, tags);
      } catch (error) {
        const mapped = mapToStandardCreateError(error);
        if (!initial.size || !ResourceCreationUnknownError.is(mapped))
          throw mapped;
        return mapped;
      }
    });
    await context.until(async () => {
      const created = await owned();
      if (created && !tags.every((tag) => created.tags?.includes(tag)))
        throw new Error("Worker creation changed");
      if (failure && !created)
        throw new ResourceOperationPendingError(
          `Cannot confirm creation of ${name}`,
          { retryAfterMs: 1000, cause: failure },
        );
      return created;
    }, matches);

    if (await context.until(read)) {
      throw new Error("New Worker already has a deployment");
    }
  }
  if (!before) {
    for (const [name, binding] of initial) {
      if (!binding.generate) continue;
      const text = await context.initialiseSecret(
        binding.ref,
        binding.generate,
      );
      // A deferred writer can reuse a saved value from an interrupted setup.
      if (service === "state-store" && name === "STATE_TOKEN") stateToken(text);
      if (typeof text !== "string" || !text.trim()) {
        throw new Error(`Missing value for secret ${name}`);
      }
      secrets.push(...secretBindings({ [name]: text }));
    }
  }

  const request = await versionRequest(params, { secrets });
  const uploadTag = randomUUID();
  request.annotations = {
    "workers/tag": uploadTag,
    ...(message && { "workers/message": message }),
  };
  const publication = await context.change("update", async () => {
    try {
      const version = await publishWorkerVersion(
        request,
        credentials.map((s) => s.name),
      );
      return { id: version.id };
    } catch (error) {
      const mapped = mapToStandardCreateError(error);

      if (ResourceCreationUnknownError.is(mapped)) {
        return { tag: uploadTag, failure: mapped };
      }
      throw mapped;
    }
  });
  const after = await context.until(() => read(publication));

  if (!after?.current) {
    throw new Error("Published code, bindings or secret revision do not match");
  }

  if (before && !isDeepStrictEqual(before.namespaces, after.namespaces)) {
    throw new Error("Durable Object namespace changed");
  }

  return params;
};
const Base = stateless(WorkerScript, {
  named: true,
  config: [
    "CompatibilityDate",
    "CompatibilityFlags",
    "Bindings",
    "DurableObjectNamespaces",
    "Secrets",
    "Observability",
    "Logpush",
    "TailConsumers",
  ],
  deploy,
});
type Options = ConstructorParameters<typeof Base>[1];
type Binding =
  | { secret: StatelessSecret; initialValue: () => string }
  | { secret: CredentialRef<string> };
export class StatelessWorkerScript extends Base {
  static validateName(name: string) {
    assertWorkerId("WorkerScript", name);
  }
  readonly #policy: Policy;
  readonly #options: Options;
  constructor(
    id: string,
    options: Omit<Options, "config"> & {
      service?: string;
      expect?: Policy["expect"];
      config: Omit<Options["config"], "Secrets"> & {
        Secrets?: Record<string, CredentialRef<string> | Binding>;
      };
    },
  ) {
    const { service, expect, config, ...rest } = options;
    const { Secrets, ...other } = config;
    const initial = new Map<string, Initial>();
    const regular: Record<string, CredentialRef<string>> = {};
    for (const [name, value] of Object.entries(Secrets ?? {})) {
      if (typeof value === "object" && value && "secret" in value) {
        if ("initialValue" in value) {
          if (
            !(value.secret instanceof StatelessSecret) ||
            typeof value.initialValue !== "function"
          )
            throw new Error(`Invalid initial value for ${name}`);
          initial.set(name, {
            ref: value.secret.defer(),
            generate: value.initialValue,
          });
        } else {
          if (!isCredentialRef(value.secret))
            throw new Error(`Invalid credential for ${name}`);
          setEntry(regular, name, value.secret);
          initial.set(name, { ref: value.secret });
        }
      } else setEntry(regular, name, value);
    }
    const base = {
      ...rest,
      config: { ...other, ...(Secrets && { Secrets: regular }) },
    };
    const policy = { service, initial, expect };
    policies.set(base, policy);
    super(id, base);
    this.#policy = policy;
    this.#options = base;
  }
  async read() {
    const { name, owner, config } = this.#options;
    assertWorkerId("WorkerScript", name);
    const key = { AccountId: accountId(), ScriptName: name };
    const worker = await readOwnedWorker(key, owner);
    const enabled = !!worker?.subdomain?.enabled;
    const id = worker ? await servingVersion(key) : undefined;
    const { service, initial } = this.#policy;
    if (
      worker &&
      !id &&
      (enabled ||
        (service && !worker.tags?.includes(`notation:service:${service}`)))
    )
      throw new Error("Worker has no deployment or is outside this service");
    if (id) {
      const version = await getDeployedVersion(key, id, {
        since: Date.now(),
        tries: 0,
      });
      const live = version.bindings ?? [];
      const bindings = config.Bindings as Params["Bindings"];
      if (
        version.id !== id ||
        [...initial.keys()].some(
          (name) =>
            !live.some((b) => b.type === "secret_text" && b.name === name),
        ) ||
        bindings?.some(
          (b) =>
            b.type === "durable_object_namespace" &&
            !b.script_name &&
            !live.some(
              (o) =>
                o.type === b.type &&
                o.name === b.name &&
                o.class_name === b.class_name &&
                !o.script_name &&
                o.namespace_id,
            ),
        )
      )
        throw new Error("Invalid Worker bindings");
    }
    if (worker && !id) {
      const versions = await listVersions(key);
      if (versions.result.length)
        throw new ResourceOperationPendingError("Waiting for publication", {
          retryAfterMs: 1000,
        });
    }
    return id ? { key, version: id, enabled } : undefined;
  }
}
