import { createHash, randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { matchError } from "@notation/blueprints-core";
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
  type StatelessDeployContext,
  isCredentialMarker,
  validateParams,
} from "@notation/resource";
import { bindingSchema, workers } from "src/api/workers";
import * as v from "valibot";
import { assertWorkerId } from "src/id";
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
  WorkerScript,
  type WorkerScriptInstance,
  type WorkerScriptSchema,
} from "src/resources/workers/worker-script";
import {
  latestDeployment,
  versionForUpdate,
} from "src/resources/workers/worker-script.shared";

type Params = WorkerScriptSchema["CreateParams"];

export async function servingVersion(params: WorkerScriptSchema["Key"]) {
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

export async function observeWorkerVersion(params: Params) {
  const serving = await servingVersion(params);
  const versions = await workers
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
        return undefined;
      }
      throw mapToStandardError(error);
    });

  if (!versions) return "pending" as const;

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

  const module = version.modules?.[0];

  if (
    version.modules?.length !== 1 ||
    !module?.content_base64 ||
    !module.name ||
    version.main_module !== module.name
  ) {
    throw new Error("Unexpected bundle");
  }

  const hash = createHash("sha256")
    .update(Buffer.from(module.content_base64, "base64"))
    .digest("base64");
  const current =
    module.name === params.MainModule &&
    hash === params.CodeSha256 &&
    version.compatibility_date === params.CompatibilityDate &&
    isDeepStrictEqual(
      sortedFlags(version.compatibility_flags ?? []),
      sortedFlags(params.CompatibilityFlags ?? []),
    );
  return { version, current };
}

function secretVersions(params: Params, preserve: boolean) {
  const secrets = params.Secrets ?? {};

  return Object.keys(secrets)
    .sort()
    .map((name) => {
      const marker: unknown = secrets[name];

      if (!isCredentialMarker(marker) || !marker.$credential.version) {
        throw new Error(`Use a credential source for Secrets.${name}`);
      }

      const version = createHash("sha256")
        .update(
          JSON.stringify([
            name,
            preserve ? "initial" : marker.$credential.version,
          ]),
        )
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
    namespaces,
    current:
      live.current &&
      inherit.size === secrets.length &&
      isDeepStrictEqual(bindings, desired),
    inherit,
  };
}

export async function readOwnedWorker(
  key: WorkerScriptSchema["Key"],
  owner: string,
) {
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

export function statelessWorkerScript(options?: {
  action: "create" | "repair" | "upgrade";
  serviceTag: string;
  preflight: (key: WorkerScriptSchema["Key"]) => Promise<void>;
}) {
  const deploy = async (
    resource: WorkerScriptInstance,
    context: StatelessDeployContext,
    { name, owner }: { name: string; owner: string },
  ) => {
    assertWorkerId("WorkerScript", name);

    const params = { ...(await resource.getParams()), ScriptName: name };
    await validateParams(resource, params, "deploy");
    const credentials = secretVersions(params, !!options);
    checkBindings(params, credentials);
    if (options) await context.until(() => options.preflight(params));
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

    if (
      options?.action === "create" &&
      exists &&
      !exists.tags?.includes(options.serviceTag)
    ) {
      throw new Error(
        "Refusing to resume a Worker created outside this service",
      );
    }

    const matches = (worker: typeof exists) =>
      !!worker &&
      isDeepStrictEqual(readLogSettings(worker, settings), settings);

    async function updateSettings() {
      if (exists && !matches(exists)) {
        await context.change("update", () =>
          editWorkerSettings(params, params),
        );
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

    if (options && before && before.inherit.size !== credentials.length) {
      throw new Error("Refusing to replace existing Worker secrets");
    }

    if (options?.action === "create" && before) {
      throw new Error(
        "Worker already has a deployment. Retry to connect to it.",
      );
    }

    if (options && options.action !== "create" && !before) {
      throw new Error(
        "State Worker deployment disappeared. Refusing to replace it.",
      );
    }

    if (options?.action === "repair") {
      if (!before?.current) {
        throw new Error(
          "Refusing to enable a different Worker version. Restore the route manually.",
        );
      }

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
      } else {
        const text = await context.credential(marker);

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
    await updateSettings();

    if (!exists) {
      const tags = options ? [tag, options.serviceTag] : [tag];

      await context.change("create", async () => {
        await createWorker(params, tags).catch((error) => {
          throw mapToStandardCreateError(error);
        });
      });
      await context.until(owned, matches);

      if (await context.until(read)) {
        throw new Error("New Worker already has a deployment");
      }
    }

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
      throw new Error(
        "Published code, bindings or secret revision do not match",
      );
    }

    if (before && !isDeepStrictEqual(before.namespaces, after.namespaces)) {
      throw new Error("Durable Object namespace changed");
    }

    return params;
  };
  return stateless(WorkerScript, {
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
}

export const StatelessWorkerScript = statelessWorkerScript();
