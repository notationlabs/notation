import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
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
import { Workflow, WorkflowsScriptTriggers } from "src/resources/workflows";
import { fail, mockFetch, ok } from "../mock-api";

// Whole deploys against a fake of the Workers and Workflows APIs, because
// deploy decides outside the resource's `create` whether to take over triggers.

type ApiTarget = { type: string; script_name: string; workflow_name: string };
type ApiTrigger = {
  type: string;
  filter: Record<string, unknown>;
  targets: ApiTarget[];
};

const scope = { app: "shop", stage: "dev" };
const Type = "cf.artifacts.repo.pushed";
const build = "shop--dev--build";
const audit = "shop--dev--audit";

let directory: string;
let runtime: NodeDurableRuntime;
let workers: Set<string>;
let workflows: Map<string, { script_name: string; class_name: string }>;
/** The triggers of each Worker, by its name. */
let triggers: Map<string, ApiTrigger[]>;
let losePutReply: boolean;
// The writes that reached the fake API, in order.
let log: string[];
let executions: number;

// Joins and orders the triggers as Cloudflare does.
function asStored(sent: ApiTrigger[]): ApiTrigger[] {
  const joined = new Map<string, ApiTrigger>();
  for (const { type, filter, targets } of sent) {
    const sorted = Object.fromEntries(Object.entries(filter).toSorted());
    const id = JSON.stringify([type, sorted]);
    const same = joined.get(id)?.targets ?? [];
    const all = new Map(
      [...same, ...targets].map((target) => [target.workflow_name, target]),
    );
    joined.set(id, {
      type,
      filter: sorted,
      targets: [...all.keys()].toSorted().map((name) => all.get(name)!),
    });
  }
  return [...joined.keys()].toSorted().map((id) => joined.get(id)!);
}

function answerTriggers(method: string, script: string, body: unknown) {
  const answer = () =>
    ok({ script_name: script, triggers: triggers.get(script) ?? [] });
  if (method === "GET") return answer();
  log.push(`${method} triggers`);
  if (method === "DELETE") {
    triggers.delete(script);
    return ok({ deleted: 1 });
  }
  const sent: ApiTrigger[] = JSON.parse(String(body));
  for (const { script_name, workflow_name } of sent.flatMap(
    (trigger) => trigger.targets,
  )) {
    const workflow = workflows.get(workflow_name);
    if (!workflow) {
      return fail(404, 10200, "workflows.api.error.workflow.not_found");
    }
    if (workflow.script_name !== script_name) {
      return fail(400, 10002, "workflows.api.error.body");
    }
  }
  triggers.set(script, asStored(sent));
  if (losePutReply) {
    losePutReply = false;
    throw new TypeError("lost response");
  }
  return answer();
}

function answerWorkflow(method: string, name: string, body: unknown) {
  if (method === "PUT") {
    log.push(`PUT ${name}`);
    const { script_name, class_name } = JSON.parse(String(body));
    workflows.set(name, { script_name, class_name });
    return ok({ name });
  }
  if (name === "settings") return ok({});
  if (!workflows.has(name)) {
    return fail(404, 10200, "workflows.api.error.workflow.not_found");
  }
  if (method === "GET") return ok({ name, ...workflows.get(name) });
  log.push(`DELETE ${name}`);
  workflows.delete(name);
  return ok({ status: "ok" });
}

function answerWorker(
  method: string,
  name: string | undefined,
  collection: string | undefined,
  body: unknown,
) {
  if (method === "POST" && !name) {
    const created = JSON.parse(String(body)).name;
    workers.add(created);
    return ok({ id: created });
  }
  if (!workers.has(name!)) {
    return fail(404, 10007, "This Worker does not exist on your account.");
  }
  if (method === "POST") return ok({ id: "v1" });
  if (method === "DELETE") {
    log.push("DELETE the Worker");
    workers.delete(name!);
    return ok();
  }
  if (collection === "deployments") {
    const versions = [{ version_id: "v1", percentage: 100 }];
    return ok({ deployments: [{ versions }] });
  }
  if (collection === "versions") {
    return ok({ id: "v1", compatibility_date: "2026-10-12", bindings: [] });
  }
  return ok({
    id: name,
    logpush: false,
    observability: { enabled: false },
    tail_consumers: [],
  });
}

// What the next collect declares.
let workerId: string;
let triggersId: string | undefined;
let declare: (target: (name: string) => any) => object[];
let Jurisdiction: "eu" | "us";

const both = (target: (name: string) => any) => [
  {
    Type,
    Filter: { repo_name: "api", namespace: "shop" },
    Targets: [target(build), target(audit)],
  },
  { Type: "cf.artifacts.repo.created", Targets: [target(audit)] },
];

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
      const declared = new Map(
        [build, audit].map((WorkflowName) => [
          WorkflowName,
          new Workflow(`workflow:${WorkflowName}`, {
            config: { WorkflowName, ClassName: "Build", Jurisdiction },
            dependencies: { script },
          }),
        ]),
      );
      if (!triggersId) return;
      new WorkflowsScriptTriggers(triggersId, {
        config: {
          Triggers: declare((name) => ({
            ScriptName: declared.get(name)!.outputRef("ScriptName"),
            WorkflowName: declared.get(name)!.outputRef("WorkflowName"),
          })) as any,
        },
        dependencies: { script },
      });
    },
    { scope },
  );

const registry = createResourceRegistry([
  WorkerScript,
  Workflow,
  WorkflowsScriptTriggers,
  std.fs.File,
]);

async function run(workflowId: "deploy" | "destroy", overrides?: Overrides) {
  const { resources } = await collect();
  const options = {
    runtime,
    resources,
    registry,
    emit: () => {},
    executionId: `${workflowId}-${++executions}`,
  };
  await (workflowId === "deploy"
    ? runHoldingDeployment({
        ...options,
        workflowId,
        params: overrides ? { overrides, approval: "all" } : undefined,
      })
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
  return nodes;
}

const decision = async () =>
  (await plan()).find(
    (node) => node.id === WorkflowsScriptTriggers.resourceId(triggersId!),
  )?.decision;

const owner = () => [...workers][0]!;

beforeEach(async () => {
  directory = await mkdtemp(path.join(tmpdir(), "notation-cf-triggers-"));
  setConfigFile(path.join(directory, "notation.config.ts"));
  await writeFile(path.join(directory, "worker.mjs"), "export default {};");
  runtime = new NodeDurableRuntime({
    deployment: scope,
    databasePath: ":memory:",
  });
  workers = new Set();
  workflows = new Map();
  triggers = new Map();
  losePutReply = false;
  log = [];
  executions = 0;
  workerId = "worker:api";
  triggersId = "triggers:api";
  declare = both;
  Jurisdiction = "eu";
  vi.stubEnv("CLOUDFLARE_ACCOUNT_ID", "acc");
  vi.stubEnv("CLOUDFLARE_API_TOKEN", "token");
  mockFetch(({ method, url, body }) => {
    const route = new URL(url).pathname.replace("/client/v4/accounts/acc/", "");
    const [service, name, worker, collection] = route.split("/");
    if (service === "triggers") return answerTriggers(method, name!, body);
    if (worker === "versions") return ok([]);
    if (service === "workflows") return answerWorkflow(method, name!, body);
    return answerWorker(method, worker, collection, body);
  });
});

afterEach(async () => {
  await runtime.close();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  setConfigFile(undefined);
  await rm(directory, { recursive: true, force: true });
});

it("sets the triggers after their workflows, and changes nothing on the next deploy", async () => {
  await run("deploy");

  expect(log.at(-1)).toBe("PUT triggers");
  expect(triggers.get(owner())).toMatchObject([
    { type: "cf.artifacts.repo.created", filter: {} },
    {
      type: Type,
      filter: { namespace: "shop", repo_name: "api" },
      targets: [{ workflow_name: audit }, { workflow_name: build }],
    },
  ]);
  expect(await decision()).toBe("noop");
  log = [];
  await run("deploy");
  expect(log).toEqual([]);
});

it("replaces the list when a trigger changes", async () => {
  await run("deploy");
  declare = (target) => [{ Type, Targets: [target(build)] }];

  expect(await decision()).toBe("update");
  await run("deploy");

  expect(triggers.get(owner())).toMatchObject([
    { type: Type, filter: {}, targets: [{ workflow_name: build }] },
  ]);
});

it("sets back triggers that were changed or deleted outside notation", async () => {
  await run("deploy");
  const before = triggers.get(owner())!;

  triggers.set(owner(), [before[0]!]);
  expect(await decision()).toBe("drift-update");
  await run("deploy");
  expect(triggers.get(owner())).toEqual(before);

  triggers.delete(owner());
  await run("deploy");
  expect(triggers.get(owner())).toEqual(before);
});

it("doesn't take over triggers that were set outside notation", async () => {
  const id = triggersId;
  triggersId = undefined;
  await run("deploy");
  const theirs = [{ type: Type, filter: { repo_name: "theirs" }, targets: [] }];
  triggers.set(owner(), theirs);
  triggersId = id;

  await expect(run("deploy")).rejects.toThrow("already has event triggers");

  expect(triggers.get(owner())).toEqual(theirs);
});

it("records triggers whose create lost its response, and deletes them when the resource is removed", async () => {
  losePutReply = true;
  await run("deploy");
  expect(triggers.get(owner())).toHaveLength(2);
  expect(await decision()).toBe("noop");

  triggersId = undefined;
  await run("deploy");
  expect(triggers.has(owner())).toBe(false);
});

it("moves the triggers to a Worker that replaces their Worker", async () => {
  await run("deploy");
  const before = owner();
  workerId = "worker:web";

  await run("deploy");

  expect(owner()).not.toBe(before);
  expect([...triggers.keys()]).toEqual([owner()]);
  expect(triggers.get(owner())![0]!.targets[0]!.script_name).toBe(owner());
});

it("declares the triggers again when a target is replaced", async () => {
  await run("deploy");
  log = [];
  Jurisdiction = "us";
  const ids = [build, audit].map((name) => `cloudflare:workflow:${name}`);

  const overrides = {
    replace: ids.map((id) => ({ id })),
    overrideLossProtection: ids,
  };
  const nodes = await plan(overrides);
  await run("deploy", {
    ...overrides,
    replace: ids.map((id) => ({
      id,
      instanceHash: nodes.find((node) => node.id === id)!.instanceHash,
    })),
  });

  expect(log[0]).toBe("DELETE triggers");
  expect(log.at(-1)).toBe("PUT triggers");
  expect(triggers.get(owner())).toHaveLength(2);
});

it("deletes the triggers before the workflows and the Worker on destroy", async () => {
  await run("deploy");
  log = [];

  await run("destroy");

  expect(log[0]).toBe("DELETE triggers");
  expect(log.at(-1)).toBe("DELETE the Worker");
  expect(triggers.size).toBe(0);
});
