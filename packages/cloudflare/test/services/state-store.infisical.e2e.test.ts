import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { statelessRun } from "@notation/reconciler";
import { sources } from "../../../1password/src/stateless";
import { request, siteUrl } from "../../../infisical/src/api";
import {
  describeE2e,
  namespaceIdOf,
  poll,
  runPrefix,
  useProject,
  versionIds,
} from "../e2e";
import { prepareWorker } from "../stateless/worker-cleanup";
import { installPreviousRuntime } from "./previous-runtime";

const item = process.env.NOTATION_E2E_INFISICAL_ITEM;

async function login(reference: string) {
  const run = statelessRun({ app: runPrefix, stage: "e2e" });
  const refs = ["project_id", "client_id", "client_secret"].map(
    (name) =>
      new sources.Field(name, { config: { reference: `${reference}/${name}` } })
        .credentials.value,
  );
  await run.deploy(refs.map((ref) => ref.resource));
  const [projectId, clientId, clientSecret] = await Promise.all(
    refs.map(run.credential),
  );

  if (typeof projectId !== "string") {
    throw new Error("Expected an Infisical project ID");
  }

  const { accessToken } = await request<{ accessToken: string }>(
    "POST",
    new URL("/api/v1/auth/universal-auth/login", siteUrl()),
    {
      body: { clientId, clientSecret },
    },
  );
  return { projectId, accessToken };
}

describeE2e("Managed state with an Infisical token", () => {
  if (!item) {
    it.skip("requires NOTATION_E2E_INFISICAL_ITEM (op://vault/item)");
    return;
  }

  const project = useProject({ state: false });
  const store = `${project.scope}state`;
  const key = runPrefix.toUpperCase().replaceAll("-", "_");

  it(
    "reuses the shared secret across checkouts and a state upgrade",
    { timeout: 480_000 },
    async () => {
      const { projectId, accessToken } = await login(item);
      const env = { INFISICAL_TOKEN: accessToken };
      const location = { projectId, environment: "dev", path: "/", key };
      const headers = { Authorization: `Bearer ${accessToken}` };
      const address = {
        projectId,
        environment: "dev",
        secretPath: "/",
        type: "shared",
      };
      const lookup = async (name = key) => {
        const query = new URLSearchParams({
          ...address,
          viewSecretValue: "false",
        });
        const response = await fetch(
          `${siteUrl()}/api/v4/secrets/${name}?${query}`,
          { headers },
        );

        if (response.status === 404) return;
        expect(response.status).toBe(200);
        const {
          secret: { id, version },
        } = (await response.json()) as {
          secret: { id: string; version: number };
        };
        return { id, version };
      };

      expect(await lookup()).toBeUndefined();
      project.onCleanup(async () => {
        if (!(await lookup())) return;
        const response = await fetch(`${siteUrl()}/api/v4/secrets/${key}`, {
          method: "DELETE",
          headers: { ...headers, "Content-Type": "application/json" },
          body: JSON.stringify(address),
        });
        if (!response.ok) {
          throw new Error(
            `Remove test secret ${key} manually (${response.status})`,
          );
        }
        expect(await lookup()).toBeUndefined();
      });
      await prepareWorker(project, store);
      installPreviousRuntime(project);
      const git = (...args: string[]) =>
        execFileSync("git", args, { cwd: project.root });
      git("init", "-q");
      symlinkSync(
        join(import.meta.dirname, "../../../infisical"),
        join(project.root, "node_modules/@notation/infisical"),
        "dir",
      );
      for (const file of ["infra/main.ts", "runtime/api.ts"]) {
        project.write(
          file,
          readFileSync(
            new URL(`../fixtures/state-store/${file}`, import.meta.url),
            "utf8",
          ).replaceAll("greeting-app", runPrefix),
        );
      }
      const config = "notation.config.ts";
      const writer = `new secrets.Secret("state", { config: ${JSON.stringify(location)} })`;
      const reader =
        writer.replace("secrets.Secret", "sources.Secret") +
        ".credentials.value";
      const original = `import { defineConfig } from "@notation/core/config";
      import { stateStore } from "@notation/cloudflare-previous/services";
      import { secrets, sources } from "@notation/infisical/stateless";
      export default defineConfig({ app: "${runPrefix}", defaultStage: "e2e", entry: "infra/main.ts",
        state: stateStore({ name: "${store}", token: ${writer} }) });`;
      project.write(config, original);
      project.onCleanup(async () => {
        if (project.read(config).includes(project.url(store))) {
          await project.notation("destroy", { env });
        }
      });
      await project.notation("deploy", { env });
      const saved = await lookup();
      expect(saved).toBeDefined();
      expect(project.read(config)).toContain(project.url(store));
      expect(existsSync(join(project.root, ".env"))).toBe(false);
      const stateId = await namespaceIdOf(store, "State");
      expect(stateId).toBeTruthy();
      const apps = (await project.workerNames()).filter(
        (name) => name !== store,
      );
      expect(apps).toHaveLength(1);
      const greeting = async (text: string) => {
        const response = await poll(project.url(apps[0]), {
          done: (r) => r.ok && r.body === text,
        });
        expect(response).toMatchObject({ ok: true, body: text });
      };
      await greeting("Hello, world!");
      git("add", config, "package.json", "infra/main.ts", "runtime/api.ts");
      git(
        "-c",
        "user.name=Notation",
        "-c",
        "user.email=test@example.invalid",
        "commit",
        "--no-gpg-sign",
        "-qm",
        "Pin state URL",
      );
      git("clone", "-q", ".", "checkout");
      const checkout = `checkout/${config}`;
      const options = { config: checkout, env };
      await project.notation("deploy", options);
      project.write(checkout, original.replace(key, `${key}_MISSING`));
      await expect(
        project.notation(["state", "deploy"], options),
      ).rejects.toThrow(/MISSING/);
      expect(await lookup(`${key}_MISSING`)).toBeUndefined();
      project.write(
        checkout,
        original.replace("cloudflare-previous", "cloudflare"),
      );
      expect(await versionIds(store)).toHaveLength(1);
      await project.notation(["state", "deploy"], options);
      expect(await versionIds(store)).toHaveLength(2);
      expect(await namespaceIdOf(store, "State")).toBe(stateId);
      expect(await lookup()).toEqual(saved);
      project.write(checkout, project.read(checkout).replace(writer, reader));
      expect(project.read(checkout)).toContain(reader);
      const plan = JSON.parse(
        await project.notation(["plan", "--json"], options),
      );
      expect(plan.nodes.length).toBeGreaterThan(0);
      expect(
        plan.nodes.every(
          (node: { decision: string }) => node.decision === "noop",
        ),
      ).toBe(true);
      const infra = "checkout/infra/main.ts";
      project.write(infra, project.read(infra).replace('"Hello"', '"Welcome"'));
      await project.notation("deploy", options);
      await greeting("Welcome, world!");
      expect(await lookup()).toEqual(saved);
      expect(existsSync(join(project.root, "checkout/.env"))).toBe(false);
    },
  );
});
