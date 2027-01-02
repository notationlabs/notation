import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  NodeDurableRuntime,
  runHoldingDeployment,
  setConfigFile,
} from "@notation/core";
import {
  createPlan,
  createResourceRegistry,
  type Overrides,
} from "@notation/reconciler";
import { collectResourceGraph } from "@notation/resource";
import * as std from "@notation/std/resources";
import { WorkerScript } from "src/resources/workers";
import { Workflow } from "src/resources/workflows";
import { fail, mockFetch, ok } from "../mock-api";

// Whole deploys against a fake of the Workers and Workflows APIs.

const scope = { app: "shop", stage: "dev" };
const name = "shop--dev--orders";

type FakeWorkflow = {
  script_name: string;
  class_name: string;
  schedules: { cron: string }[];
  /** The Worker version that the workflow was last published with. */
  runs: string;
};

let directory: string;
let runtime: NodeDurableRuntime;
/** The versions of each Worker, by its name, the latest last. */
let workers: Map<string, string[]>;
let workflows: Map<string, FakeWorkflow>;
// The writes that reached the fake API, in order.
let log: string[];

function fakeCloudflare() {
  let versions = 0;
  mockFetch(({ method, url, body }) => {
    const route = new URL(url).pathname.replace("/client/v4/accounts/acc/", "");
    const sent = () => JSON.parse(String(body));
    const [service, , worker, collection] = route.split("/");

    if (service === "workflows") {
      const workflow = route.split("/")[1]!;
      if (route === "workflows/settings") return ok({});
      if (route.endsWith("/versions")) return ok([]);
      const existing = workflows.get(workflow);
      if (method === "PUT") {
        const { script_name, class_name, schedules = [] } = sent();
        const runs = workers.get(script_name)?.at(-1);
        if (!runs) {
          return fail(500, 10001, "workflows.api.error.internal_server");
        }
        log.push(`put ${workflow}`);
        workflows.set(workflow, { script_name, class_name, schedules, runs });
        return ok({ name: workflow });
      }
      if (!existing) {
        return fail(404, 10200, "workflows.api.error.workflow.not_found");
      }
      if (method === "GET") return ok({ name: workflow, ...existing });
      log.push(`delete ${workflow}`);
      workflows.delete(workflow);
      return ok({ status: "ok" });
    }

    if (method === "POST" && !worker) {
      workers.set(sent().name, []);
      return ok({ id: sent().name });
    }
    const uploaded = workers.get(worker!);
    if (!uploaded) {
      return fail(404, 10007, "This Worker does not exist on your account.");
    }
    if (method === "POST") {
      const id = `v${++versions}`;
      log.push(`upload ${id}`);
      uploaded.push(id);
      return ok({ id });
    }
    if (method === "DELETE") {
      log.push("delete the Worker");
      workers.delete(worker!);
      return ok();
    }
    if (collection === "deployments") {
      return ok({
        deployments: [
          { versions: [{ version_id: uploaded.at(-1), percentage: 100 }] },
        ],
      });
    }
    if (collection === "versions") {
      return ok({
        id: uploaded.at(-1),
        compatibility_date: "2026-10-12",
        bindings: [],
      });
    }
    return ok({
      id: worker,
      logpush: false,
      observability: { enabled: false },
      tail_consumers: [],
    });
  });
}

// What the next collect declares.
let workerId: string;
let schedules: { cron: string }[];
let changes: { WorkflowName?: string; Jurisdiction?: "eu" | "us" };

const collect = () =>
  collectResourceGraph(
    () => {
      const code = new std.fs.File("code", {
        config: { filePath: "worker.mjs" },
      });
      const script = new WorkerScript(workerId, {
        config: { CompatibilityDate: "2026-10-12" },
        dependencies: { code },
      });
      new Workflow("workflow:orders", {
        config: {
          WorkflowName: name,
          ClassName: "OrderWorkflow",
          Schedules: schedules,
          ...changes,
        },
        dependencies: { script },
      });
    },
    { scope },
  );

const registry = createResourceRegistry([WorkerScript, Workflow, std.fs.File]);

async function run(workflowId: "deploy" | "destroy", executionId: string) {
  const { resources } = await collect();
  const options = {
    runtime,
    resources,
    registry,
    emit: () => {},
    executionId,
  };
  await (workflowId === "deploy"
    ? runHoldingDeployment({ ...options, workflowId })
    : runHoldingDeployment({
        ...options,
        workflowId,
        params: { approval: "all" },
      }));
}

async function plan(overrides?: Overrides) {
  const { resources } = await collect();
  const { nodes } = await createPlan({
    resources,
    state: runtime.state,
    registry,
    deploymentId: "shop:dev",
    overrides,
    ...scope,
  });
  return nodes.find((node) => node.id === "cloudflare:workflow:orders");
}

const decision = async () => (await plan())?.decision;

const writeCode = (reply: string) =>
  writeFile(path.join(directory, "worker.mjs"), `export default "${reply}";`);

beforeEach(async () => {
  directory = await mkdtemp(path.join(tmpdir(), "notation-cf-workflow-"));
  setConfigFile(path.join(directory, "notation.config.ts"));
  await writeCode("v1");
  runtime = new NodeDurableRuntime({
    deployment: scope,
    databasePath: ":memory:",
  });
  workers = new Map();
  workflows = new Map();
  log = [];
  workerId = "worker:api";
  schedules = [{ cron: "0 9 * * MON" }];
  changes = {};
  vi.stubEnv("CLOUDFLARE_ACCOUNT_ID", "acc");
  vi.stubEnv("CLOUDFLARE_API_TOKEN", "token");
  fakeCloudflare();
});

afterEach(async () => {
  runtime.close();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  setConfigFile(undefined);
  await rm(directory, { recursive: true, force: true });
});

describe("a deploy of a Workflow", () => {
  it("publishes each new version of the Worker to the workflow, and otherwise leaves it", async () => {
    await run("deploy", "first");
    expect(log).toEqual(["upload v1", `put ${name}`]);
    expect(workflows.get(name)!.runs).toBe("v1");

    expect(await decision()).toBe("noop");
    log = [];
    await run("deploy", "second");
    expect(log).toEqual([]);

    await writeCode("v2");
    expect(await decision()).toBe("update");
    await run("deploy", "third");
    expect(log).toEqual(["upload v2", `put ${name}`]);
    expect(workflows.get(name)!.runs).toBe("v2");
    expect(await decision()).toBe("noop");
  });

  it("publishes a new version to a workflow whose Worker's state had no version", async () => {
    await run("deploy", "first");
    const { resourceStateStore } = await import("@notation/reconciler/durable");
    for (const [id, field] of [
      ["cloudflare:worker:api", "VersionId"],
      ["cloudflare:workflow:orders", "ScriptVersionId"],
    ] as const) {
      await runtime.storeClient.updateStore({
        definition: resourceStateStore,
        id: runtime.state.storeId(id),
        updater: (draft: any) => {
          delete draft.output[field];
          delete draft.params[field];
        },
      });
    }
    expect(await decision()).toBe("noop");

    await writeCode("v2");
    await run("deploy", "second");
    expect(workflows.get(name)!.runs).toBe("v2");
  });

  it("moves the workflow to a Worker that replaces its Worker, without a replace of the workflow", async () => {
    await run("deploy", "first");
    log = [];

    workerId = "worker:web";
    expect(await decision()).toBe("update");
    await run("deploy", "second");

    expect(log).toEqual(["upload v2", `put ${name}`, "delete the Worker"]);
    expect(workers.has(workflows.get(name)!.script_name)).toBe(true);
  });

  it("changes nothing when the schedules are only in another order", async () => {
    schedules = [{ cron: "0 9 * * MON" }, { cron: "0 6 1 * *" }];
    await run("deploy", "first");
    workflows.get(name)!.schedules.reverse();

    expect(await decision()).toBe("noop");
  });

  it("sets back a schedule that was changed outside notation", async () => {
    await run("deploy", "first");
    workflows.get(name)!.schedules = [];

    expect(await decision()).toBe("drift-update");
    await run("deploy", "second");
    expect(workflows.get(name)!.schedules).toEqual([{ cron: "0 9 * * MON" }]);
  });

  it("fails when another workflow has the name, and leaves that workflow as it is", async () => {
    const existing = {
      script_name: "billing",
      class_name: "Billing",
      schedules: [],
      runs: "b1",
    };
    workflows.set(name, { ...existing });

    await expect(run("deploy", "first")).rejects.toThrow(
      `A workflow named ${name} already exists`,
    );
    await run("destroy", "destroy").catch(() => {});
    expect(workflows.get(name)).toEqual(existing);
  });

  it("deletes the workflow before its Worker on destroy", async () => {
    await run("deploy", "first");
    log = [];

    await run("destroy", "destroy");

    expect(log).toEqual([`delete ${name}`, "delete the Worker"]);
  });
});

describe("a change that replaces a Workflow", () => {
  const replace = {
    replace: [{ id: "cloudflare:workflow:orders" }],
    overrideLossProtection: ["cloudflare:workflow:orders"],
  };

  beforeEach(() => run("deploy", "first"));

  it.each([
    { WorkflowName: "shop--dev--renamed" },
    { Jurisdiction: "us" as const },
  ])("is refused, as it would delete the instances: %j", async (change) => {
    changes = change;
    log = [];

    const message =
      "cloudflare:workflow:orders: Cloudflare can't change the name or the jurisdiction of a workflow, so a replace deletes the workflow with its instances";
    await expect(plan()).rejects.toThrow(message);
    await expect(run("deploy", "second")).rejects.toThrow(
      "a replace deletes the workflow with its instances",
    );
    expect(log).toEqual([]);
  });

  it("is allowed with --replace and --override-loss-protection", async () => {
    changes = { Jurisdiction: "us" };

    await expect(plan(replace)).resolves.toMatchObject({
      decision: "replace",
      replaceOrder: "delete-first",
    });
  });

  it("is refused for the account, even with --override-loss-protection", async () => {
    vi.stubEnv("CLOUDFLARE_ACCOUNT_ID", "other");

    // Plan reads the Worker first, and refuses to move it too.
    await expect(plan(replace)).rejects.toThrow(
      "CLOUDFLARE_ACCOUNT_ID is other, but this",
    );
  });
});
