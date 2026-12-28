import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, vi } from "vitest";
import { setConfigFile } from "@notation/core";
import { calls, fail, mockFetch, ok } from "../mock-api";

export const name = "shop--prod--state";
export const origin = `https://${name}.team.workers.dev`;
export const writes = () =>
  calls.filter((c) => c.method !== "GET").map((c) => c.method);
export let root: string;
export function bundle(revision: number) {
  writeFileSync(
    join(root, "index.mjs"),
    `export class State { fetch() { return new Response('${revision}') } }`,
  );
}

export function fakeWorkers() {
  const tokens = new Map<string, Map<string, string>>();

  function slot(candidate: string) {
    const active = tokens.get(cloud.versions.at(-1)?.id ?? "");

    if (active?.get("STATE_TOKEN") === candidate) return "primary";

    if (active?.get("STATE_TOKEN_NEXT") === candidate) return "next";
  }

  const accepts = async (candidate: string) => Boolean(slot(candidate));
  const cloud = {
    accepts,
    deployed() {
      const version = cloud.versions.at(-1);
      if (!cloud.worker?.subdomain?.enabled || !version) return;
      const token = tokens.get(version.id)?.get("STATE_TOKEN");
      if (!token) throw new Error("Missing uploaded STATE_TOKEN");
      return { ...version, token };
    },
    install: { candidate: randomUUID() },
    rotate: { candidate: randomUUID() },
    worker: undefined as
      | {
          name: string;
          tags?: string[];
          logpush?: boolean;
          subdomain?: { enabled: boolean; previews_enabled?: boolean };
        }
      | undefined,
    versions: [] as {
      id: string;
      exports: Record<string, unknown>;
      bindings: unknown[];
      modules: { content_base64: string }[];
    }[],
    data: new Map<string, Map<string, string>>(),
    namespace: "ns-1",
    lag: { worker: 0, deployments: 0, version: 0, route: 0, versions: 0 },
    interrupt: "",
    failure: "",
    traffic: undefined as
      { version_id: string; percentage: number }[] | undefined,
    omitModules: false,
    versionsNotFound: false,
    throttleOnce: new Set<string>(),
  };
  mockFetch(async (call) => {
    if (cloud.interrupt === "offline") throw new TypeError("disconnected");

    const { method, url, body } = call;
    const { pathname, searchParams } = new URL(url);
    const namespaces = "/client/v4/accounts/acc/storage/kv/namespaces";
    const cache = { id: "opaque-id", title: "cache" };

    if (method === "GET" && pathname === namespaces) return ok([cache]);

    if (method === "GET" && pathname === `${namespaces}/${cache.id}`) {
      return ok(cache);
    }

    const route = `${method} ${pathname.replace("/client/v4/accounts/acc/workers", "")}`;
    const payload = body ? JSON.parse(String(body)) : undefined;
    const missing = () =>
      fail(404, 10007, "This Worker does not exist on your account.");

    if (cloud.throttleOnce.delete(route)) return fail(200, 971, "Rate limited");

    switch (route) {
      case "GET /client/v4/user/tokens/verify":
        return ok({ status: "active" });
      case `GET /workers/${name}`:
        if (!cloud.worker || cloud.lag.worker-- > 0) return missing();

        return ok({
          ...cloud.worker,
          subdomain: {
            ...cloud.worker.subdomain,
            enabled: Boolean(
              cloud.worker.subdomain?.enabled && cloud.lag.route-- <= 0,
            ),
          },
        });
      case "GET /subdomain":
        return ok({ subdomain: "team" });
      case `GET /workers/${name}/versions`:
        if (cloud.versionsNotFound) {
          cloud.versionsNotFound = false;
          return missing();
        }

        return ok(
          cloud.versions
            .slice()
            .reverse()
            .slice(cloud.lag.versions-- > 0 ? 1 : 0)
            .map((v) => ({ id: v.id })),
        );
      case "POST /workers":
        if (cloud.failure === "reject worker") {
          return fail(403, 10000, "Denied");
        }

        if (cloud.worker) {
          return fail(
            409,
            10040,
            "A Worker with the name '{name}' already exists. Choose a different name.",
          );
        }

        cloud.worker = payload;

        if (cloud.interrupt === "worker") {
          throw new TypeError("lost worker response");
        }

        return ok(cloud.worker);
      case `PATCH /workers/${name}`:
        if (!cloud.worker) return missing();

        if (cloud.failure === "reject route") return fail(403, 10000, "Denied");

        if (cloud.failure === "before route") {
          return fail(500, 10001, "Route failed");
        }

        Object.assign(cloud.worker, payload);

        if (cloud.failure === "after route") {
          return fail(500, 10001, "Route failed");
        }

        return ok(cloud.worker);
      case `GET /scripts/${name}/deployments`: {
        const latest = cloud.versions.at(
          cloud.versions.length && cloud.lag.deployments-- > 0 ? -2 : -1,
        );
        const versions = cloud.traffic ?? [
          { version_id: latest?.id, percentage: 100 },
        ];
        return ok({
          deployments: latest
            ? [{ id: "d", strategy: "percentage", versions }]
            : [],
        });
      }
      case `POST /workers/${name}/versions`: {
        if (cloud.failure === "reject version")
          return fail(403, 10000, "Upload denied");
        if (cloud.failure === "before version") {
          return fail(500, 10001, "Upload failed");
        }

        const id = `v${cloud.versions.length + 1}`;
        const slots = new Map<string, string>();

        for (const binding of payload.bindings) {
          if (binding.type !== "inherit" && binding.type !== "secret_text") {
            continue;
          }

          const value =
            binding.type === "inherit"
              ? tokens.get(binding.version_id)?.get(binding.name)
              : binding.text;
          delete binding.text;

          if (!value) return fail(400, 10021, "Invalid inheritance");

          slots.set(binding.name, value);
        }

        call.body = JSON.stringify(payload);

        if (!cloud.worker) return missing();

        if (searchParams.get("deploy") !== "true") {
          throw new Error("No deployment");
        }

        tokens.set(id, slots);

        for (const [key, exp] of Object.entries<{
          state?: string;
          storage?: string;
        }>(payload.exports ?? {})) {
          if (exp.state === "deleted") cloud.data.delete(key);
          else if (exp.storage === "sqlite" && !cloud.data.has(key)) {
            cloud.data.set(key, new Map());
          }
        }

        const version = {
          ...payload,
          id,
          bindings: payload.bindings.map((b: { name: string }) =>
            slots.has(b.name) ? { type: "secret_text", name: b.name } : b,
          ),
        };
        cloud.versions.push(version);

        if (cloud.failure === "other upload") {
          version.annotations["workers/tag"] = randomUUID();
          return fail(500, 10001, "Upload failed");
        }

        if (cloud.failure === "after version") {
          cloud.lag.deployments = cloud.lag.versions = 3;
          return fail(500, 10001, "Upload failed");
        }

        if (cloud.interrupt === "replace") {
          cloud.namespace = "ns-2";
          cloud.data.set("State", new Map());
        }

        if (cloud.interrupt === "version") {
          cloud.interrupt = "offline";
          throw new TypeError("lost version response");
        }

        return ok(version);
      }
    }

    const version = cloud.versions.find(
      (v) => route === `GET /workers/${name}/versions/${v.id}`,
    );

    if (!version) throw new Error(`Unexpected ${route}`);

    if (cloud.lag.version-- > 0) {
      return fail(
        404,
        10071,
        "The requested Worker version could not be found, please check the ID being passed and try again.",
      );
    }

    const modules =
      searchParams.get("include") === "modules" && !cloud.omitModules
        ? version.modules
        : undefined;
    const bindings = version.bindings.map((binding) =>
      (binding as { type: string }).type === "durable_object_namespace"
        ? { ...(binding as object), namespace_id: cloud.namespace }
        : binding,
    );
    return ok({ ...version, modules, bindings });
  });
  return cloud;
}

beforeEach(() => {
  calls.length = 0;
  root = mkdtempSync(join(tmpdir(), "state-worker-"));
  writeFileSync(join(root, "notation.config.ts"), "export default {}");
  setConfigFile(join(root, "notation.config.ts"));
  bundle(1);
  vi.stubEnv("CLOUDFLARE_ACCOUNT_ID", "acc");
  vi.stubEnv("CLOUDFLARE_API_TOKEN", "mock");
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  setConfigFile(undefined);
  rmSync(root, { recursive: true, force: true });
});
