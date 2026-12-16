import { execFileSync, spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, readFileSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import { describeE2e, poll, runPrefix, useProject, versionIds } from "../e2e";
import { prepareWorker } from "../stateless/worker-cleanup";

const vault = process.env.NOTATION_E2E_1PASSWORD_VAULT;

describeE2e("Managed state with a 1Password token", () => {
  if (!vault) {
    it.skip("requires NOTATION_E2E_1PASSWORD_VAULT");
    return;
  }

  const project = useProject({ state: false });
  const title = `Notation test ${randomUUID()}`;
  const store = `${project.scope}state`;
  const config = "notation.config.ts";

  function item() {
    const result = spawnSync(
      "op",
      ["item", "get", title, `--vault=${vault}`, "--format=json"],
      { encoding: "utf8" },
    );

    if (result.status !== 0) {
      if (
        result.status === 1 &&
        result.stderr.includes(`"${title}" isn't an item`)
      ) {
        return;
      }

      throw new Error(`Cannot check the test item ${title} in 1Password`);
    }

    const {
      id,
      version,
      vault: location,
      title: actual,
      category,
    } = JSON.parse(result.stdout);
    expect(actual).toBe(title);
    expect(category).toBe("API_CREDENTIAL");
    return { id, version, vault: location.id };
  }

  it(
    "deploys from a clean checkout with read-only access to the same item",
    { timeout: 480_000 },
    async () => {
      expect(item()).toBeUndefined();
      project.onCleanup(async () => {
        const created = item();

        if (created) {
          execFileSync(
            "op",
            [
              "item",
              "delete",
              created.id,
              `--vault=${created.vault}`,
              "--archive",
            ],
            { stdio: "ignore" },
          );
        }
      });
      await prepareWorker(project, store);
      const git = (...args: string[]) =>
        execFileSync("git", args, { cwd: project.root });
      git("init", "-q");
      symlinkSync(
        join(import.meta.dirname, "../../../1password"),
        join(project.root, "node_modules/@notation/1password"),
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

      const writer = `new secrets.ApiCredential("state", { config: ${JSON.stringify({ vault, title })} })`;
      const reader = `new sources.Field("state", { config: { reference: ${JSON.stringify(`op://${vault}/${title}/credential`)} } }).credentials.value`;
      project.write(
        config,
        `import { defineConfig } from "@notation/core/config";
      import { stateStore } from "@notation/cloudflare/services";
      import { secrets, sources } from "@notation/1password/stateless";
      export default defineConfig({ app: "${runPrefix}", defaultStage: "e2e", entry: "infra/main.ts",
        state: stateStore({ name: "${store}", token: ${writer} }) });`,
      );
      project.onCleanup(async () => {
        if (project.read(config).includes(project.url(store))) {
          await project.notation("destroy");
        }
      });

      await project.notation("deploy");
      const created = item();
      expect(created).toBeDefined();
      expect(project.read(config)).toContain(project.url(store));
      expect(existsSync(join(project.root, ".env"))).toBe(false);
      const versions = await versionIds(store);
      const apps = (await project.workerNames()).filter(
        (name) => name !== store,
      );
      expect(apps).toHaveLength(1);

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
      const checkout = "checkout/notation.config.ts";
      const options = { config: checkout };
      await project.notation("deploy", options);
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
      project.write(
        "checkout/infra/main.ts",
        project.read("checkout/infra/main.ts").replace('"Hello"', '"Welcome"'),
      );
      await project.notation("deploy", options);
      const response = await poll(project.url(apps[0]), {
        done: (r) => r.ok && r.body === "Welcome, world!",
      });
      expect(response).toMatchObject({ ok: true, body: "Welcome, world!" });
      expect(await versionIds(store)).toEqual(versions);
      expect(item()).toEqual(created);
      expect(existsSync(join(project.root, "checkout/.env"))).toBe(false);
    },
  );
});
