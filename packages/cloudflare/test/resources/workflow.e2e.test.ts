import { mkdirSync, symlinkSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { beforeAll, expect, it } from "vitest";
import { api, describeE2e, runPrefix, useProject, versionIds } from "../e2e";

type CloudflareWorkflow = {
  id: string;
  name: string;
  script_name: string;
  class_name: string;
  jurisdiction?: string;
  schedules?: { cron: string }[];
};

type WorkflowVersion = {
  id: string;
  class_name: string;
  limits: { steps: number };
  concurrency?: { limit: number };
  default_retention: { success_retention: number; error_retention: number };
};

// The tests never start an instance, because Cloudflare bills for them. Each
// schedule first fires in about half a year.
const month = ((new Date().getUTCMonth() + 6) % 12) + 1;

describeE2e("Workflow", () => {
  const project = useProject();
  const orders = `${project.scope}orders`;
  const taken = `${project.scope}taken`;

  const settings = {
    ClassName: "OrderWorkflow",
    Jurisdiction: "eu",
    // Cloudflare returns the schedules in another order, and stores the
    // expressions as they are.
    Schedules: [{ cron: `5  2 11 ${month} *` }, { cron: `01 2 10 ${month} *` }],
    Limits: { steps: 50 },
    Concurrency: { limit: 3 },
    DefaultRetention: {
      success_retention: "1.5 hours",
      error_retention: 60000,
    },
  };

  function writeProject({
    worker = "worker:api",
    config = settings,
    workflows = { "workflow:orders": orders },
  }: {
    worker?: string;
    config?: object;
    workflows?: Record<string, string>;
  } = {}) {
    const declarations = Object.entries(workflows).map(
      ([id, WorkflowName]) => `
      new workflows.Workflow(${JSON.stringify(id)}, {
        config: ${JSON.stringify({ WorkflowName, ...config })},
        dependencies: { script },
      });`,
    );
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
      ${declarations.join("\n")}
      `,
    );
  }

  const writeWorker = (reply: string) =>
    project.write(
      "worker/api.ts",
      `
      import { WorkflowEntrypoint } from "cloudflare:workers";

      export class OrderWorkflow extends WorkflowEntrypoint {
        async run(_event, step) {
          return step.do("reply", async () => "${reply}");
        }
      }

      export default { fetch: () => new Response("${reply}") };
      `,
    );

  async function read<T>(route: string): Promise<T | undefined> {
    const response = await api<T>("GET", route);
    if (response.status === 404) return undefined;
    if (!response.success) {
      throw new Error(
        `Reading ${route} failed: ${JSON.stringify(response.errors)}`,
      );
    }
    return response.result;
  }

  const getWorkflow = (name: string) =>
    read<CloudflareWorkflow>(`/workflows/${name}`);

  /** The versions of the workflow, the latest first. */
  const versionsOf = async (name: string) =>
    (await read<WorkflowVersion[]>(`/workflows/${name}/versions`))!;

  const putWorkflow = async (name: string, body: object) => {
    const response = await api("PUT", `/workflows/${name}`, body);
    expect(response.errors).toEqual([]);
  };

  async function deleteWorkflow(name: string) {
    const response = await api("DELETE", `/workflows/${name}`);
    if (!response.success && response.status !== 404) {
      throw new Error(
        `Deleting the workflow ${name} failed: ${JSON.stringify(response.errors)}`,
      );
    }
  }

  const decisions = async () => {
    const { nodes } = await project.plan();
    return Object.fromEntries(
      nodes.map((node: { id: string; decision: string }) => [
        node.id,
        node.decision,
      ]),
    );
  };

  beforeAll(() => {
    // Cleanups run in reverse order, so this check is registered first to run
    // last.
    project.onCleanup(async () => {
      const found = await read<CloudflareWorkflow[]>(
        `/workflows?search=${runPrefix}&per_page=100`,
      );
      const left = found!.map((workflow) => workflow.name);
      if (left.length > 0) {
        throw new Error(`The run left these workflows: ${left.join(", ")}`);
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
    writeWorker("v1");
    writeProject();
  });

  it("creates a workflow with its settings", async () => {
    await project.notation("deploy");

    const [script] = await project.workerNames();
    const workflow = await getWorkflow(orders);
    expect(workflow).toMatchObject({
      name: orders,
      script_name: script,
      class_name: "OrderWorkflow",
      jurisdiction: "eu",
    });
    expect(workflow!.schedules!.map(({ cron }) => cron).sort()).toEqual(
      settings.Schedules.map(({ cron }) => cron).sort(),
    );
    expect(await versionsOf(orders)).toMatchObject([
      {
        class_name: "OrderWorkflow",
        limits: { steps: 50 },
        concurrency: { limit: 3 },
        default_retention: {
          success_retention: 5_400_000,
          error_retention: 60_000,
        },
      },
    ]);
  });

  it("changes nothing on the next deploy", async () => {
    const before = await versionsOf(orders);

    expect(await decisions()).toMatchObject({
      "cloudflare:worker:api": "noop",
      "cloudflare:workflow:orders": "noop",
    });
    await project.notation("deploy");

    expect((await versionsOf(orders)).map(({ id }) => id)).toEqual(
      before.map(({ id }) => id),
    );
  });

  it("publishes new code of the Worker to the workflow", async () => {
    const [script] = await project.workerNames();
    writeWorker("v2");

    expect(await decisions()).toMatchObject({
      "cloudflare:workflow:orders": "update",
    });
    await project.notation("deploy");

    expect(await versionIds(script!)).toHaveLength(2);
    expect(await versionsOf(orders)).toHaveLength(2);
    expect(await decisions()).toMatchObject({
      "cloudflare:workflow:orders": "noop",
    });
  });

  it("clears the settings that are removed from code", async () => {
    const { ClassName, Jurisdiction } = settings;
    writeProject({ config: { ClassName, Jurisdiction } });
    await project.notation("deploy");

    expect(await getWorkflow(orders)).not.toHaveProperty("schedules");
    const [latest] = await versionsOf(orders);
    expect(latest).not.toHaveProperty("concurrency");
    expect(latest!.limits.steps).toBeGreaterThan(50);
    expect(latest!.default_retention.error_retention).toBeGreaterThan(60_000);
  });

  it("explains a schedule that only Cloudflare can refuse", async () => {
    const before = await getWorkflow(orders);
    writeProject({
      config: { ...settings, Schedules: [{ cron: `0 0 * ${month} ?` }] },
    });

    await expect(project.notation("deploy")).rejects.toThrow(
      `Cloudflare refused the config of the workflow ${orders}`,
    );
    expect(await getWorkflow(orders)).toEqual(before);
  });

  it("sets back a class and a schedule that were changed outside notation", async () => {
    writeProject();
    const { id, script_name } = (await getWorkflow(orders))!;
    await putWorkflow(orders, { script_name, class_name: "Other" });

    await project.notation("deploy");

    const workflow = await getWorkflow(orders);
    expect(workflow).toMatchObject({ id, class_name: "OrderWorkflow" });
    expect(workflow!.schedules).toHaveLength(2);
  });

  it("refuses a change that would replace the workflow, and keeps the workflow", async () => {
    const before = await getWorkflow(orders);
    writeProject({ config: { ...settings, Jurisdiction: "us" } });

    await expect(project.notation("deploy")).rejects.toThrow(
      "a replace deletes the workflow with its instances",
    );
    expect(await getWorkflow(orders)).toEqual(before);
  });

  it("moves the workflow to a new Worker, and keeps the workflow", async () => {
    const before = (await getWorkflow(orders))!;
    writeProject({ worker: "worker:web" });

    await project.notation("deploy");

    const names = await project.workerNames();
    expect(names).not.toContain(before.script_name);
    expect(await getWorkflow(orders)).toMatchObject({
      id: before.id,
      script_name: names[0],
    });
  });

  it("creates a workflow again that was deleted outside notation", async () => {
    await deleteWorkflow(orders);
    expect(await getWorkflow(orders)).toBeUndefined();

    await project.notation("deploy");

    expect(await getWorkflow(orders)).toMatchObject({ jurisdiction: "eu" });
  });

  it("fails to deploy a workflow whose name another workflow has, and leaves that workflow", async () => {
    const { script_name } = (await getWorkflow(orders))!;
    project.onCleanup(() => deleteWorkflow(taken));
    await putWorkflow(taken, { script_name, class_name: "Other" });
    const before = await getWorkflow(taken);

    writeProject({
      worker: "worker:web",
      workflows: { "workflow:orders": orders, "workflow:taken": taken },
    });
    await expect(project.notation("deploy")).rejects.toThrow(
      `A workflow named ${taken} already exists`,
    );
    expect(await getWorkflow(taken)).toEqual(before);
  });

  it("deletes its own workflow on destroy, and no other workflow", async () => {
    await project.notation("destroy");

    expect(await getWorkflow(orders)).toBeUndefined();
    expect(await getWorkflow(taken)).toBeDefined();
  });
});
