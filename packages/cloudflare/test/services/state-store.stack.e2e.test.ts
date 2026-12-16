import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, renameSync } from "node:fs";
import { join } from "node:path";
import { parseEnv } from "node:util";
import { expect, it } from "vitest";
import {
  describeE2e,
  kvNamespacesWithPrefix,
  namespaceIdOf,
  poll,
  runPrefix,
  useProject,
  versionIds,
} from "../e2e";
import { prepareWorker } from "../stateless/worker-cleanup";
import { installPreviousRuntime } from "./previous-runtime";

describeE2e("Managed state with a Worker bound to KV", () => {
  const project = useProject({ state: false });
  const fixture = (file: string) =>
    readFileSync(
      new URL(`../fixtures/state-store/${file}`, import.meta.url),
      "utf8",
    ).replaceAll("greeting-app", runPrefix);

  it(
    "updates the application independently of the state Worker",
    { timeout: 480_000 },
    async () => {
      const store = `${project.scope}state`;
      await prepareWorker(project, store);
      execFileSync("git", ["init", "-q"], { cwd: project.root });
      project.write(".gitignore", ".env*\nnode_modules/\n");
      const config = "notation.config.ts";
      const infra = "infra/main.ts";
      const handler = "runtime/api.ts";
      const deploy = () => project.notation("deploy");
      const plan = async () =>
        JSON.parse(await project.notation(["plan", "--json"])).nodes as {
          id: string;
          decision: string;
        }[];
      const namespaces = () => kvNamespacesWithPrefix(runPrefix);

      installPreviousRuntime(project);
      project.write(
        config,
        fixture(config).replace(
          "cloudflare/services",
          "cloudflare-previous/services",
        ),
      );
      project.write(infra, fixture(infra));
      project.write(handler, fixture(handler));
      expect(await namespaces()).toEqual([]);
      let destroyed = false;
      project.onCleanup(async () => {
        if (!destroyed && project.read(config).includes(project.url(store))) {
          await project.notation("destroy");
        }
      });

      await deploy();
      expect(project.read(config)).toContain(project.url(store));
      const saved = project.read(".env");
      const token = parseEnv(saved).NOTATION_STATE_TOKEN;

      if (!token || !/^[0-9a-f]{64}$/.test(token)) {
        throw new Error("Expected a generated 32-byte state token");
      }

      expect(project.read(config).includes(token)).toBe(false);
      const apps = (await project.workerNames()).filter(
        (name) => name !== store,
      );
      expect(apps).toHaveLength(1);
      const [app] = apps;
      const greeting = async (body: string) => {
        const response = await poll(project.url(app), {
          done: (r) => r.ok && r.body === body,
        });
        expect(response).toMatchObject({ ok: true, body });
      };
      await greeting("Hello, world!");
      const original = await namespaces();
      expect(original).toMatchObject([{ title: `${runPrefix}-messages` }]);
      const stateId = await namespaceIdOf(store, "State");
      expect(stateId).toBeTruthy();
      const storeVersions = await versionIds(store);
      const appVersions = await versionIds(app);
      expect(storeVersions).toHaveLength(1);

      const file = join(project.root, ".env");
      const backup = `${file}.saved`;
      renameSync(file, backup);

      try {
        await expect(deploy()).rejects.toThrow(
          "NOTATION_STATE_TOKEN is not set",
        );
        expect(existsSync(file)).toBe(false);
        const wrong = "NOTATION_STATE_TOKEN=wrong\n";
        project.write(".env", wrong);
        await expect(project.notation(["state", "deploy"])).rejects.toThrow();
        expect(project.read(".env") === wrong).toBe(true);
        expect(await versionIds(store)).toEqual(storeVersions);
      } finally {
        renameSync(backup, file);
      }

      project.write(config, fixture(config));
      await deploy();
      expect(project.read(config)).toContain(project.url(store));
      expect(await versionIds(store)).toEqual(storeVersions);
      expect(await versionIds(app)).toEqual(appVersions);
      await project.notation(["state", "deploy"]);
      expect(project.read(".env") === saved).toBe(true);
      const upgraded = await versionIds(store);
      expect(upgraded).toHaveLength(2);
      expect(await namespaceIdOf(store, "State")).toBe(stateId);
      expect(await versionIds(app)).toEqual(appVersions);
      expect((await plan()).filter((node) => node.decision !== "noop")).toEqual(
        [],
      );
      await greeting("Hello, world!");

      project.write(infra, fixture(infra).replace('"Hello"', '"Welcome"'));
      expect(
        (await plan()).filter((node) => node.decision !== "noop"),
      ).toMatchObject([{ id: "welcome", decision: "update" }]);
      await deploy();
      await greeting("Welcome, world!");
      expect(await versionIds(app)).toEqual(appVersions);

      project.write(handler, fixture(handler).replace("world!", "Cloudflare!"));
      await deploy();
      await greeting("Welcome, Cloudflare!");
      expect(await versionIds(app)).toHaveLength(appVersions.length + 1);
      expect(await namespaces()).toEqual(original);
      expect(await versionIds(store)).toEqual(upgraded);

      await project.notation("destroy");
      destroyed = true;
      await expect
        .poll(project.workerNames, { timeout: 30000, interval: 1000 })
        .toEqual([store]);
      expect(await namespaces()).toEqual([]);
      expect(await namespaceIdOf(store, "State")).toBe(stateId);
    },
  );
});
