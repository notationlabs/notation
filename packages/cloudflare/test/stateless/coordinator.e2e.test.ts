import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { connectRemoteRuntime } from "@notation/durable/remote";
import { DurableStateBackend } from "@notation/reconciler/durable";
import { expect, it, vi } from "vitest";
import {
  api,
  describeE2e,
  kvNamespacesWithPrefix,
  namespaceIdOf,
  runPrefix,
  useProject,
  versionIds,
} from "../e2e";
import { prepareWorker } from "./worker-cleanup";

describeE2e("Stateless Durable coordinator", () => {
  const project = useProject({ state: false });
  it("deploys, renames and destroys a KV namespace across coordinator upgrades and token rotation", async () => {
    const name = `${project.scope}state`;
    const path = await prepareWorker(project, name);
    const bundle = readFileSync(
      new URL("../../dist/services/runtime.mjs", import.meta.url),
      "utf8",
    );
    project.write("code/index.mjs", bundle);
    project.write(
      "infra/main.ts",
      `
      import { stateCoordinator } from "@notation/cloudflare/stateless";
      import { sources } from "@notation/std/stateless";
      const token = new sources.Env("token", { config: { key: "CANDIDATE", version: process.env.REVISION! } });
      stateCoordinator("state", {
        name: "${name}", owner: "${runPrefix}", bundle: "code/index.mjs",
        token: token.credentials.value
      });
    `,
    );
    const url = project.url(name);
    const first = randomUUID();
    const second = randomUUID();

    async function deploy(revision: string, candidate = "") {
      await project.notation("deploy", {
        env: { REVISION: revision, CANDIDATE: candidate },
      });
      return versionIds(name);
    }

    async function health(token: string, version: string, status: number) {
      await expect
        .poll(
          async () => {
            const response = await fetch(`${url}/health`, {
              headers: { Authorization: `Bearer ${token}` },
              redirect: "error",
              signal: AbortSignal.timeout(5000),
            }).catch(() => undefined);
            return [response?.status, response?.headers.get("x-state-version")];
          },
          { timeout: 90000, interval: 1000 },
        )
        .toEqual([status, version]);
    }

    const app = `${runPrefix}-shop`;
    const deployment = `${app}:prod`;
    const config = "shop/notation.config.ts";
    project.write(
      config,
      `import { sources } from "@notation/std/stateless";
      const token = new sources.Env("state", { config: { key: "NOTATION_STATE_TOKEN" } });
      export default {
        app: "${app}", defaultStage: "prod", entry: "infra/main.ts",
        state: { url: "${url}", token: token.credentials.value },
      };`,
    );

    function cache(title: string) {
      project.write(
        "shop/infra/main.ts",
        `import {kv} from "@notation/cloudflare/resources";
        new kv.KVNamespace("cache", {config:{Title:"${title}"}});`,
      );
    }

    const run = (command: "deploy" | "destroy" | string[], token: string) =>
      project.notation(command, {
        config,
        env: {
          NOTATION_STATE_TOKEN: token,
          NOTATION_DATABASE_PATH: ":memory:",
        },
      });

    async function checkpoint(token: string) {
      const runtime = await vi.waitFor(
        () =>
          connectRemoteRuntime({
            url: `${url}/${encodeURIComponent(deployment)}`,
            token,
            reconnectTimeout: 5000,
          }),
        { timeout: 30000, interval: 1000 },
      );

      try {
        const state = new DurableStateBackend(runtime.stores, deployment);
        return await state.get("cache");
      } finally {
        runtime.close();
      }
    }

    const installed = await deploy("r1", first);
    expect(installed).toHaveLength(1);
    await health(first, installed[0], 200);
    await health(second, installed[0], 401);
    const original = `${app}-cache`;
    const renamed = `${app}-renamed`;
    expect(await kvNamespacesWithPrefix(app)).toEqual([]);
    expect(await checkpoint(first)).toBeUndefined();
    cache(original);
    await expect(run(["plan", "--json"], second)).rejects.toThrow(
      "Could not connect",
    );
    await run("deploy", first);
    const created = await kvNamespacesWithPrefix(app);
    expect(created).toHaveLength(1);
    const { id } = created[0];
    project.onCleanup(async () => {
      const remaining = (await kvNamespacesWithPrefix(app)).find(
        (n) => n.id === id,
      );

      if (!remaining) return;

      expect([original, renamed]).toContain(remaining.title);
      expect(
        (await api("DELETE", `/storage/kv/namespaces/${id}`)).success,
      ).toBe(true);
    });
    expect(await checkpoint(first)).toMatchObject({
      output: { NamespaceId: id, Title: original },
    });
    const namespace = await namespaceIdOf(name, "State");
    expect(namespace).toBeTruthy();
    project.write(
      "code/index.mjs",
      bundle.replace('"no-store"', '"private, no-store"'),
    );
    const upgraded = await deploy("r1");
    expect(upgraded).toHaveLength(2);
    await health(first, upgraded[0], 200);
    expect(await namespaceIdOf(name, "State")).toBe(namespace);
    cache(renamed);
    const plan = JSON.parse(await run(["plan", "--json"], first));
    expect(plan.nodes).toMatchObject([{ decision: "update" }]);
    await run("deploy", first);
    expect(await kvNamespacesWithPrefix(app)).toEqual([{ id, title: renamed }]);
    expect(await checkpoint(first)).toMatchObject({
      output: { NamespaceId: id, Title: renamed },
    });
    const rotated = await deploy("r2", second);
    expect(rotated).toHaveLength(3);
    await health(second, rotated[0], 200);
    await health(first, rotated[0], 401);
    expect(await namespaceIdOf(name, "State")).toBe(namespace);
    expect(await checkpoint(second)).toMatchObject({
      output: { NamespaceId: id, Title: renamed },
    });
    await vi.waitFor(
      async () => {
        await expect(run(["plan", "--json"], first)).rejects.toThrow(
          "Could not connect",
        );
        expect(
          JSON.parse(await run(["plan", "--json"], second)).nodes,
        ).toMatchObject([{ decision: "noop" }]);
      },
      { timeout: 60000, interval: 2000 },
    );
    await run("destroy", second);
    expect(await kvNamespacesWithPrefix(app)).toEqual([]);
    expect(await checkpoint(second)).toBeUndefined();
    expect((await api("GET", path)).result.subdomain).toMatchObject({
      enabled: true,
      previews_enabled: false,
    });
    expect(await deploy("r2")).toEqual(rotated);
  });
});
