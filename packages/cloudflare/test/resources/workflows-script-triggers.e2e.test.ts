import { mkdirSync, symlinkSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { beforeAll, expect, it } from "vitest";
import { api, describeE2e, runPrefix, useProject } from "../e2e";

type StoredTrigger = {
  type: string;
  filter: Record<string, unknown>;
  targets: { type: string; script_name: string; workflow_name: string }[];
};

type Trigger = {
  Type: string;
  Filter: Record<string, string>;
  /** The IDs of the target workflows. */
  Targets: ("build" | "audit")[];
};

const pushed = "cf.artifacts.repo.pushed";
const created = "cf.artifacts.repo.created";

// The tests never start an instance, because Cloudflare bills for them. Each
// filter names a repository that doesn't exist.
const repo = `${runPrefix}-repo`;

describeE2e("WorkflowsScriptTriggers", () => {
  const project = useProject();
  const names = {
    build: `${project.scope}build`,
    audit: `${project.scope}audit`,
  };

  // In another order than Cloudflare's, with a trigger that Cloudflare joins to
  // another one, and with characters that it could store in another form.
  const unusual: Trigger[] = [
    {
      Type: pushed,
      Filter: { repo_name: repo, namespace: " É e\u0301/*\u{1f600}\n%20" },
      Targets: ["build"],
    },
    { Type: created, Filter: { repo_name: repo }, Targets: ["build", "audit"] },
    {
      Type: pushed,
      Filter: { namespace: " É e\u0301/*\u{1f600}\n%20", repo_name: repo },
      Targets: ["audit", "build"],
    },
  ];
  const simple: Trigger[] = [
    { Type: pushed, Filter: { repo_name: repo }, Targets: ["build"] },
  ];

  /** The Workers that owned triggers. */
  const owners = new Set<string>();

  function writeProject({
    worker = "worker:api",
    triggers,
    jurisdiction = "eu",
  }: {
    worker?: string;
    triggers?: Trigger[];
    jurisdiction?: string;
  }) {
    const list = (triggers ?? []).map(
      ({ Type, Filter, Targets }) =>
        `{ Type: ${JSON.stringify(Type)}, Filter: ${JSON.stringify(Filter)}, Targets: [${Targets.map((id) => `target(${id})`).join(", ")}] }`,
    );
    const workflow = (id: keyof typeof names) =>
      `const ${id} = new workflows.Workflow("workflow:${id}", { config: { WorkflowName: "${names[id]}", ClassName: "Build", Jurisdiction: "${jurisdiction}" }, dependencies: { script } });`;
    project.write(
      "infra/main.ts",
      `
      import { bundle } from "@notation/build/resources";
      import { workers, workflows } from "@notation/cloudflare/resources";

      const code = bundle({
        id: "api",
        platform: "workerd",
        entry: "worker/api.ts",
      });
      const script = new workers.WorkerScript(${JSON.stringify(worker)}, {
        config: { CompatibilityDate: "2026-10-12" },
        dependencies: { code },
      });
      ${workflow("build")}
      ${workflow("audit")}
      const target = (workflow) => ({
        ScriptName: workflow.outputRef("ScriptName"),
        WorkflowName: workflow.outputRef("WorkflowName"),
      });
      ${triggers ? `new workflows.WorkflowsScriptTriggers("triggers:api", { config: { Triggers: [${list.join(", ")}] }, dependencies: { script } });` : ""}
      `,
    );
  }

  async function call(
    method: "GET" | "PUT" | "DELETE",
    owner: string,
    body?: object,
  ) {
    const { errors, result } = await api<{ triggers: StoredTrigger[] }>(
      method,
      `/triggers/${owner}`,
      body,
    );
    expect(errors).toEqual([]);
    return result.triggers;
  }

  const triggersOf = (owner: string) => call("GET", owner);

  async function ownerName() {
    const [name] = await project.workerNames();
    owners.add(name!);
    return name!;
  }

  async function decision(): Promise<string | undefined> {
    const { nodes } = await project.plan();
    return nodes.find(
      (node: { id: string }) =>
        node.id === "cloudflare:workflows-script-triggers:triggers:api",
    )?.decision;
  }

  beforeAll(() => {
    // Cloudflare keeps the triggers of a deleted Worker, so the check for
    // leftover Workers doesn't find them.
    project.onCleanup(async () => {
      const left: string[] = [];
      for (const owner of owners) {
        if ((await triggersOf(owner)).length > 0) left.push(owner);
      }
      if (left.length > 0) {
        throw new Error(
          `The run left the triggers of these Workers: ${left.join(", ")}`,
        );
      }
    });
    const link = path.join(project.root, "node_modules/@notation/build");
    mkdirSync(path.dirname(link), { recursive: true });
    symlinkSync(
      fileURLToPath(
        new URL("../../node_modules/@notation/build", import.meta.url),
      ),
      link,
      "dir",
    );
    project.write(
      "worker/api.ts",
      `
      import { WorkflowEntrypoint } from "cloudflare:workers";

      export class Build extends WorkflowEntrypoint {
        async run() {}
      }

      export default { fetch: () => new Response("ok") };
      `,
    );
  });

  it("sets the triggers of a new Worker", async () => {
    writeProject({ triggers: unusual });
    await project.notation("deploy");

    const owner = await ownerName();
    const target = (workflow_name: string) => ({
      type: "workflow",
      script_name: owner,
      workflow_name,
    });
    const targets = [target(names.audit), target(names.build)];
    expect(await triggersOf(owner)).toEqual([
      { type: created, filter: { repo_name: repo }, targets },
      { type: pushed, filter: unusual[0]!.Filter, targets },
    ]);
  });

  it("plans no change after the deploy", async () => {
    expect(await decision()).toBe("noop");
  });

  it("replaces the triggers when the config changes", async () => {
    writeProject({ triggers: simple });
    expect(await decision()).toBe("update");
    await project.notation("deploy");

    expect(await triggersOf(await ownerName())).toMatchObject([
      { type: pushed, targets: [{ workflow_name: names.build }] },
    ]);
    expect(await decision()).toBe("noop");
  });

  it("sets back triggers that were changed or deleted outside notation", async () => {
    const owner = await ownerName();
    const before = await triggersOf(owner);

    await call("PUT", owner, [{ ...before[0], type: created }]);
    expect(await decision()).toBe("drift-update");
    await project.notation("deploy");
    expect(await triggersOf(owner)).toEqual(before);

    await call("DELETE", owner);
    expect(await decision()).toBe("drift-recreate");
    await project.notation("deploy");
    expect(await triggersOf(owner)).toEqual(before);
  });

  it("explains that Cloudflare refused a trigger, and keeps the triggers", async () => {
    const owner = await ownerName();
    const before = await triggersOf(owner);
    const count = (length: number): Trigger[] =>
      Array.from({ length }, (_, i) => ({
        ...simple[0]!,
        Filter: { repo_name: `${repo}-${i}` },
      }));

    const unknown = { ...simple[0]!, Type: "cf.artifacts.repo.unknown" };
    writeProject({ triggers: [...simple, unknown] });
    await expect(project.notation("deploy")).rejects.toThrow(
      "Check that each Type is an event type that Cloudflare knows",
    );
    expect(await triggersOf(owner)).toEqual(before);

    writeProject({ triggers: count(6) });
    await expect(project.notation("deploy")).rejects.toThrow(
      "at most 5 triggers with the same repository event",
    );
    expect(await triggersOf(owner)).toEqual(before);

    writeProject({ triggers: count(5) });
    await project.notation("deploy");
    expect(await triggersOf(owner)).toHaveLength(5);
  });

  it("declares the triggers again when their workflow is replaced", async () => {
    writeProject({ triggers: simple, jurisdiction: "us" });
    const ids = ["cloudflare:workflow:build", "cloudflare:workflow:audit"];
    const override = ids.flatMap((id) => ["--override-loss-protection", id]);
    const { nodes } = await project.plan([
      ...ids.flatMap((id) => ["--replace", id]),
      ...override,
    ]);
    const replaced = nodes.filter(({ id }) => ids.includes(id));
    await project.notation([
      "deploy",
      ...replaced.flatMap(({ id, instanceHash }) => [
        "--replace",
        `${id}@${instanceHash}`,
      ]),
      ...override,
    ]);

    expect(await triggersOf(await ownerName())).toHaveLength(1);
    expect(await decision()).toBe("noop");
  });

  it("moves the triggers to a new Worker", async () => {
    const before = await ownerName();
    writeProject({
      worker: "worker:web",
      triggers: simple,
      jurisdiction: "us",
    });
    await project.notation("deploy");

    const owner = await ownerName();
    expect(owner).not.toBe(before);
    expect(await triggersOf(before)).toEqual([]);
    expect(await triggersOf(owner)).toMatchObject([
      { targets: [{ script_name: owner }] },
    ]);
  });

  it("doesn't take over triggers that were set outside notation", async () => {
    const owner = await ownerName();
    const [mine] = await triggersOf(owner);
    const rest = { worker: "worker:web", jurisdiction: "us" };
    writeProject(rest);
    await project.notation("deploy");
    expect(await triggersOf(owner)).toEqual([]);

    const theirs = [{ ...mine, type: created }];
    await call("PUT", owner, theirs);
    try {
      writeProject({ ...rest, triggers: simple });
      await expect(project.notation("deploy")).rejects.toThrow(
        "already has event triggers",
      );
      expect(await triggersOf(owner)).toEqual(theirs);
    } finally {
      await call("DELETE", owner);
    }
  });

  it("deletes the triggers on destroy", async () => {
    await project.notation("deploy");
    const owner = await ownerName();
    expect(await triggersOf(owner)).toHaveLength(1);

    await project.notation("destroy");

    expect(await triggersOf(owner)).toEqual([]);
    expect(await project.workerNames()).toEqual([]);
  });
});
