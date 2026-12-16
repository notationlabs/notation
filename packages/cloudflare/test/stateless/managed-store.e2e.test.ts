import { randomUUID } from "node:crypto";
import { cpSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import {
  api,
  describeE2e,
  namespaceIdOf,
  runPrefix,
  useProject,
  versionIds,
} from "../e2e";
import { prepareWorker } from "./worker-cleanup";

describeE2e("Managed Cloudflare state store", () => {
  const project = useProject({ state: false });
  const config = "notation.config.ts";

  function configure(name: string, provider = "cloudflare") {
    project.write(
      config,
      `
      import { defineConfig } from "@notation/core/config";
      import { sources } from "@notation/std/stateless";
      import { stateStore } from "@notation/${provider}/services";
      const token = new sources.Env("state", { config: { key: "TEST_STORE_TOKEN" } });
      export default defineConfig({
        app: "${runPrefix}", defaultStage: "e2e", entry: "infra/main.ts",
        state: stateStore({ name: "${name}", token: token.credentials.value }),
      });`,
    );
    project.write(
      "infra/main.ts",
      `import { fs } from "@notation/std/resources";
      new fs.File("manifest", { config: { filePath: "package.json" } });`,
    );
  }

  it("preserves app state across an explicit upgrade and leaves the store on destroy", async () => {
    const name = `${project.scope}managed`;
    const path = await prepareWorker(project, name);
    const env = { TEST_STORE_TOKEN: randomUUID() };
    const client = {
      ...env,
      CLOUDFLARE_ACCOUNT_ID: "",
      CLOUDFLARE_API_TOKEN: "",
    };
    const plan = async () =>
      JSON.parse(await project.notation(["plan", "--json"], { env: client }))
        .nodes;
    const pkg = join(import.meta.dirname, "../..");
    const previous = "node_modules/@notation/cloudflare-previous";
    cpSync(join(pkg, "dist"), join(project.root, previous, "dist"), {
      recursive: true,
    });
    symlinkSync(
      join(pkg, "node_modules"),
      join(project.root, previous, "node_modules"),
      "dir",
    );
    project.write(
      `${previous}/package.json`,
      project.read("node_modules/@notation/cloudflare/package.json"),
    );
    const bundle = `${previous}/dist/services/runtime.mjs`;
    project.write(
      bundle,
      project.read(bundle).replace('"no-store"', '"private, no-store"'),
    );
    configure(name, "cloudflare-previous");
    await project.notation("deploy", { env });
    expect(project.read(config)).toContain(project.url(name));
    const versions = await versionIds(name);
    expect(versions).toHaveLength(1);
    const namespace = await namespaceIdOf(name, "State");
    expect(namespace).toBeTruthy();
    expect(await plan()).toMatchObject([{ id: "manifest", decision: "noop" }]);

    configure(name);
    await project.notation("deploy", { env });
    expect(await versionIds(name)).toEqual(versions);
    await project.notation(["state", "deploy"], { env });
    const upgraded = await versionIds(name);
    expect(upgraded).toHaveLength(2);
    await expect
      .poll(
        async () => {
          const response = await fetch(`${project.url(name)}/health`, {
            headers: { Authorization: `Bearer ${env.TEST_STORE_TOKEN}` },
            redirect: "error",
            signal: AbortSignal.timeout(5000),
          }).catch(() => undefined);
          return [response?.status, response?.headers.get("x-state-version")];
        },
        { timeout: 90000, interval: 1000 },
      )
      .toEqual([200, upgraded[0]]);
    expect(await namespaceIdOf(name, "State")).toBe(namespace);
    expect(await plan()).toMatchObject([{ id: "manifest", decision: "noop" }]);
    await project.notation(["state", "deploy"], { env });
    expect(await versionIds(name)).toEqual(upgraded);
    await project.notation("destroy", { env: client });
    expect(await plan()).toMatchObject([
      { id: "manifest", decision: "create" },
    ]);
    expect((await api("GET", path)).result.subdomain.enabled).toBe(true);
  });

  it("resumes after creation and repairs an interrupted publish without uploading twice", async () => {
    const name = `${project.scope}resume`;
    const path = await prepareWorker(project, name);
    configure(name);
    const env = { TEST_STORE_TOKEN: randomUUID() };
    project.write(
      "interrupt.mjs",
      `
      const request = globalThis.fetch;
      globalThis.fetch = async (url, init) => {
        const response = await request(url, init);
        if (init?.method === "POST" && new URL(url).pathname.endsWith(process.env.STOP_AFTER) && response.ok) {
          console.error("Interrupted after successful POST");
          process.exit(42);
        }
        return response;
      };`,
    );
    const interrupt = (after: string) =>
      project.notation("deploy", {
        env: {
          ...env,
          NODE_OPTIONS: "--import=./interrupt.mjs",
          STOP_AFTER: after,
        },
      });
    await expect(interrupt("/workers/workers")).rejects.toThrow(
      "Interrupted after successful POST",
    );
    expect((await api("GET", path)).result.tags).toContain(
      "notation:service:state-store",
    );
    await expect(interrupt(`/workers/${name}/versions`)).rejects.toThrow(
      "Interrupted after successful POST",
    );
    await expect(project.notation("deploy", { env })).rejects.toThrow(
      "notation state deploy",
    );
    await project.notation(["state", "deploy"], { env });
    expect(await versionIds(name)).toHaveLength(1);
    expect(project.read(config)).toContain(project.url(name));
    await project.notation("deploy", { env });
    await project.notation("destroy", { env });
  });
});
