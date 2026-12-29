import { readFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test, vi } from "vitest";
import { changes, engines, expectSettled, using } from "./helpers/checks";
import { cloudflareError } from "./helpers/cloud";
import { Project } from "./helpers/project";

const handler = 'export default {fetch() {return new Response("ok")}}';

function script(project: Project, id: string) {
  const record = project
    .records()
    .find((r) => r.id === `cloudflare:worker:${id}`)!;
  const worker = project.cloud.workers.get(String(record.output.ScriptName))!;
  expect(worker.version?.id).toBeTruthy();
  expect(record.output.VersionId).toBe(worker.version!.id);
  expect(record.params.Bindings).toEqual(worker.version!.bindings);
  expect(worker.version!.modules).toMatchObject([
    {
      name: `${id}.mjs`,
      content_base64: readFileSync(join(project.dir, `${id}.mjs`), "base64"),
    },
  ]);
  return worker;
}

test("a plan reads independent Worker settings together", async () => {
  await using project = await Project.create();
  const { cloud } = project;
  const app = "workers subdomain";
  await project.write("api.mjs", handler);
  await project.deploy(app);
  // The script needs settings and deployments, then the serving version.
  // The route needs settings and the account subdomain.
  for (const at of [0, 3]) {
    cloud.resetRequests();
    const stalled = cloud.stall(at);
    const plan = project.plan(app);
    try {
      // Time the overlap from the first request, excluding CLI startup and
      // reads that must complete before the next pair can start.
      await Promise.race([stalled.reached, plan]);
      await vi.waitFor(
        () => {
          const calls = cloud.requests.map(({ name }) => name);
          expect(
            calls.length,
            `No parallel read while holding ${calls[at]} (saw ${calls.join(", ")})`,
          ).toBeGreaterThan(at + 1);
        },
        { timeout: 5000 },
      );
    } finally {
      stalled.resume();
    }
    expect(changes(await plan)).toEqual([]);
    expect(cloud.requests).toHaveLength(5);
    expect(cloud.writes).toEqual([]);
  }
});

test.each(engines)(
  "switch engines after binding D1, Vectorize and Artifacts with %s",
  async (first) => {
    await using project = await Project.create();
    const { cloud } = project;
    const second = first === "blood" ? "typescript" : "blood";
    await project.write("api.mjs", handler);
    const app = "workers data";
    await project.deploy(app, ...using(first));
    await expectSettled(project, app);
    const api = script(project, "api");
    const [db] = cloud.databases.keys();
    const bindings = [
      { type: "d1", name: "DB", database_id: db },
      { type: "vectorize", name: "PRODUCTS", index_name: "inventory-products" },
      { type: "artifacts", name: "AGENTS", namespace: "inventory-agents" },
    ];
    expect(api.version!.bindings).toEqual(bindings);

    cloud.databases.clear();
    await project.deploy(app, ...using(second));
    await expectSettled(project, app);
    const [replacement] = cloud.databases.keys();
    expect(replacement).not.toBe(db);
    expect(script(project, "api").version!.bindings).toEqual([
      { ...bindings[0], database_id: replacement },
      ...bindings.slice(1),
    ]);

    await project.deploy("workers", ...using(first));
    await expectSettled(project, "workers");
    expect(script(project, "api").version!.bindings).toEqual([]);
    await project.destroy("workers", ...using(second));
    expect(cloud.inventory()).toEqual([]);
    expect(project.records()).toEqual([]);
  },
);

const app = "workers workflow";
const flow = "inventory--dev--report";

async function modules(
  project: Project,
  host: "api" | "web",
  cls = "Report",
  body = "",
) {
  for (const name of ["api", "web"]) {
    const source =
      name === host
        ? `import { WorkflowEntrypoint } from "cloudflare:workers";
export class ${cls} extends WorkflowEntrypoint { async run() { ${body} } }
${handler}`
        : handler;
    await project.write(`${name}.mjs`, source);
  }
}

function expectWorkflow(project: Project, host: "api" | "web", cls = "Report") {
  const api = script(project, "api");
  const web = script(project, "web");
  const owner = host === "api" ? api : web;
  const binding = {
    type: "workflow",
    name: "REPORT",
    workflow_name: flow,
    class_name: cls,
  };
  for (const [worker, peer, name] of [
    [api, web, "WEB"],
    [web, api, "API"],
  ] as const) {
    expect(worker.version!.bindings).toHaveLength(2);
    expect(worker.version!.bindings).toContainEqual({
      type: "service",
      name,
      service: peer.name,
    });
    expect(worker.version!.bindings).toContainEqual(
      worker === owner ? binding : { ...binding, script_name: owner.name },
    );
  }
  expect(project.cloud.workflows.get(flow)).toEqual({
    // The cloud makes these.
    id: expect.any(String),
    versions: expect.any(Array),
    script_name: owner.name,
    class_name: cls,
    scriptVersion: owner.version!.id,
    schedules: [{ cron: "5 9 * * MON" }, { cron: "10 4 * * FRI" }],
    limits: { steps: 50 },
    concurrency: { limit: 3 },
    default_retention: { success_retention: "12 hours" },
  });
  expect(
    project.records().find((r) => r.id === "cloudflare:workflow:report"),
  ).toMatchObject({
    params: {
      ScriptName: owner.name,
      ClassName: cls,
      ScriptVersionId: owner.version!.id,
    },
    dependsOn: [`cloudflare:worker:${host}`],
  });
}

test.each(engines)(
  "move a workflow and rename its class after creating mutually bound Workers with %s",
  async (first) => {
    await using project = await Project.create();
    const { cloud } = project;
    const second = first === "blood" ? "typescript" : "blood";
    await modules(project, "api");
    await project.deploy(app, ...using(first));
    await expectSettled(project, app);
    expectWorkflow(project, "api");
    const plan = await project.plan(app, ...using(second));
    expect(
      plan.find((node) => node.id === "cloudflare:workflow:report")?.group,
    ).toEqual({ type: "Worker", id: "api" });

    cloud.resetRequests();
    await modules(project, "web");
    await project.deploy(app, ...using(second));
    await expectSettled(project, app);
    expectWorkflow(project, "web");

    const renamed = app + " class=Summary";
    await modules(project, "web", "Summary");
    await project.deploy(renamed, ...using(first));
    await expectSettled(project, renamed);
    expectWorkflow(project, "web", "Summary");
    expect(cloud.writes.filter((w) => w.startsWith("DELETE"))).toEqual([]);
    await project.destroy(renamed, ...using(second));
    expect(cloud.inventory()).toEqual([]);
    expect(project.records()).toEqual([]);
    expect(cloud.unknown).toEqual([]);
  },
);

test.each(engines)(
  "recover Workers that %s created without a version",
  async (first) => {
    await using project = await Project.create();
    const { cloud } = project;
    const second = first === "blood" ? "typescript" : "blood";
    await modules(project, "api");
    cloud.refuse = ({ name }) =>
      name.endsWith("/versions")
        ? cloudflareError(
            400,
            10068,
            "The uploaded script has no registered event handlers. Please visit the following website for more information: https://developers.cloudflare.com/workers/runtime-apis/handlers/.",
          )
        : undefined;
    await expect(project.deploy(app, ...using(first))).rejects.toThrow(
      /no registered event handlers/,
    );
    // Blood can start the peer before retrying the placeholder's upload.
    // TypeScript can stop with just the placeholder.
    const empty = [...cloud.workers.values()];
    expect(empty.length).toBeGreaterThan(0);
    for (const worker of empty) {
      expect(worker.version).toBeUndefined();
    }
    expect(cloud.workflows.size).toBe(0);
    cloud.refuse = undefined;
    await project.deploy(app, ...using(second));
    for (const worker of empty) {
      expect(cloud.workers.get(worker.name)).toBe(worker);
    }
    expect(cloud.workers.size).toBe(2);
    await expectSettled(project, app);
    expectWorkflow(project, "api");
  },
);

test.each(engines)(
  "retry a workflow PUT after %s deployed new code",
  async (first) => {
    await using project = await Project.create();
    const { cloud } = project;
    const second = first === "blood" ? "typescript" : "blood";
    await modules(project, "api");
    await project.deploy(app, ...using(first));
    const previous = cloud.workflows.get(flow)!.scriptVersion;
    await modules(project, "api", "Report", "return 42");
    cloud.refuse = ({ name }) =>
      name === `PUT /workflows/${flow}`
        ? cloudflareError(400, 10002, "workflows.api.error.body")
        : undefined;
    await expect(project.deploy(app, ...using(first))).rejects.toThrow(
      /refused the config/i,
    );
    expect(script(project, "api").version!.id).not.toBe(previous);
    expect(cloud.workflows.get(flow)!.scriptVersion).toBe(previous);
    cloud.refuse = undefined;
    cloud.resetRequests();
    await project.deploy(app, ...using(second));
    expect(cloud.writes).toEqual([`PUT /workflows/${flow}`]);
    await expectSettled(project, app);
    expectWorkflow(project, "api");
  },
);

test.each(engines)(
  "repair workflow and Worker drift with %s",
  async (engine) => {
    await using project = await Project.create();
    const { cloud } = project;
    await modules(project, "api");
    await project.deploy(app, ...using(engine));
    const api = script(project, "api");
    const found = cloud.workflows.get(flow)!;
    found.class_name = "Changed";
    delete found.schedules;
    cloud.resetRequests();
    await project.deploy(app, ...using(engine));
    expect(cloud.writes).toEqual([`PUT /workflows/${flow}`]);
    expectWorkflow(project, "api");
    api.logpush = true;
    cloud.resetRequests();
    await project.deploy(app, ...using(engine));
    expect(api.logpush).toBe(false);
    expect(cloud.writes).toEqual([
      `PATCH /workers/workers/${api.name}`,
      `POST /workers/workers/${api.name}/versions`,
      `PUT /workflows/${flow}`,
    ]);
    await expectSettled(project, app);
    expectWorkflow(project, "api");

    const manual = app + " without=schedules";
    cloud.resetRequests();
    await project.deploy(manual, ...using(engine));
    expect(cloud.writes).toEqual([`PUT /workflows/${flow}`]);
    expect(cloud.workflows.get(flow)!.schedules ?? []).toEqual([]);
    await expectSettled(project, manual);
  },
);

test.each(engines)(
  "restore a missing host and break the cycle created with %s",
  async (first) => {
    await using project = await Project.create();
    const { cloud } = project;
    const second = first === "blood" ? "typescript" : "blood";
    // Web refers to the API only through the workflow. Moving the export
    // to web breaks the cycle without changing either binding declaration.
    const combined = app + " data without=api-service";
    await modules(project, "api");
    await project.deploy(combined, ...using(first));
    await expectSettled(project, combined);
    const original = script(project, "api");
    const web = script(project, "web");
    const report = {
      name: "REPORT",
      type: "workflow",
      workflow_name: flow,
      class_name: "Report",
    };
    expect(web.version!.bindings).toEqual([
      { ...report, script_name: original.name },
    ]);

    cloud.workers.delete(original.name);
    cloud.resetRequests();
    await project.deploy(combined, ...using(second));
    await expectSettled(project, combined);
    const api = script(project, "api");
    expect(api.version!.id).not.toBe(original.version!.id);
    expect(api.version!.bindings).toEqual(original.version!.bindings);
    expect(cloud.workflows.get(flow)!.scriptVersion).toBe(api.version!.id);
    expect(cloud.writes).not.toContain(`DELETE /workflows/${flow}`);

    await modules(project, "web");
    for (const engine of engines) {
      expect(changes(await project.plan(combined, ...using(engine)))).toEqual([
        "update cloudflare:worker:api",
        "update cloudflare:worker:web",
        "update cloudflare:workflow:report",
        "update std:worker:api:code",
        "update std:worker:web:code",
      ]);
    }
    await project.deploy(combined, ...using(first));
    await expectSettled(project, combined);
    expect(web.version!.bindings).toEqual([report]);
    expect(cloud.workflows.get(flow)!.scriptVersion).toBe(web.version!.id);
    await project.destroy(combined, ...using(second));
    expect(cloud.inventory()).toEqual([]);
  },
);

const producer = `export default {
  async fetch(request, env) {
    await env.JOBS.send(await request.json());
    return new Response("queued");
  }
}`;
const processor = `export default {
  async queue(batch) {
    for (const message of batch.messages) message.ack();
  }
}`;

// Follow the deployed binding to the queue, then the consumer to its Worker.
// script() checks both modules against the files in this test project.
async function sendJob(project: Project, expectedQueue: string) {
  const { cloud } = project;
  const sender = script(project, "producer");
  const receiver = script(project, "processor");
  const [binding] = sender.version!.bindings;
  expect(binding).toEqual({
    type: "queue",
    name: "JOBS",
    queue_name: expectedQueue,
  });
  const [id] = [...cloud.queues].find(
    ([, q]) => q.queue_name === binding!.queue_name,
  )!;
  const consumer = cloud.consumers.get(id)!;
  expect(consumer.script).toBe(receiver.name);
  const load = async (name: string) => {
    const [module] = cloud.workers.get(name)!.version!.modules;
    return (
      await import(`data:text/javascript;base64,${module!.content_base64}`)
    ).default;
  };
  const api = await load(sender.name);
  const target = await load(consumer.script!);
  const received: unknown[] = [];
  const request = new Request("https://inventory.test/", {
    method: "POST",
    body: JSON.stringify({ id: 42 }),
  });
  const response = await api.fetch(request, {
    [binding!.name]: {
      async send(body: unknown) {
        await target.queue({
          queue: binding!.queue_name,
          messages: [{ body, ack: () => received.push(body) }],
        });
      },
    },
  });
  expect(await response.text()).toBe("queued");
  expect(received).toEqual([{ id: 42 }]);
  return consumer;
}

test.each(engines)(
  "detach a queue consumer before deleting its Worker or dead-letter queue, starting with %s",
  async (first) => {
    await using project = await Project.create();
    const { cloud } = project;
    const second = first === "blood" ? "typescript" : "blood";
    await project.write("producer.mjs", producer);
    await project.write("processor.mjs", processor);
    const app = "queues workers dead";
    await project.deploy(app, ...using(first));
    await expectSettled(project, app);
    const initial = await sendJob(project, "inventory-jobs");
    expect(initial.dead_letter_queue).toBe("inventory-failed");
    const [dead] = [...cloud.queues].find(
      ([, q]) => q.queue_name === initial.dead_letter_queue,
    )!;
    const { queue_id: queue, consumer_id: consumer } = initial;
    const path = `/queues/${queue}/consumers/${consumer}`;

    const renamed = "queues workers limits name=renamed";
    cloud.resetRequests();
    await project.deploy(renamed, ...using(second));
    await expectSettled(project, renamed);
    const updated = await sendJob(project, "renamed");
    expect(updated.consumer_id).toBe(consumer);
    expect(updated.dead_letter_queue).toBeUndefined();
    expect(updated.settings.batch_size).toBe(5);
    expect(cloud.writes.indexOf(`PUT ${path}`)).toBeGreaterThanOrEqual(0);
    expect(cloud.writes.indexOf(`DELETE /queues/${dead}`)).toBeGreaterThan(
      cloud.writes.indexOf(`PUT ${path}`),
    );

    await project.deploy(app, ...using(first));
    await expectSettled(project, app);
    const restored = await sendJob(project, "inventory-jobs");
    expect(restored.consumer_id).toBe(consumer);
    expect(restored.dead_letter_queue).toBe("inventory-failed");
    const [replacement] = [...cloud.queues].find(
      ([, q]) => q.queue_name === restored.dead_letter_queue,
    )!;
    cloud.resetRequests();
    const plan = await project.plan(
      app,
      ...using(first),
      "--replace",
      "cloudflare:worker:processor",
    );
    const hash = plan.find(
      (node) => node.id === "cloudflare:worker:processor",
    )!.instanceHash;
    await project.deploy(
      app,
      ...using(second),
      "--replace",
      `cloudflare:worker:processor@${hash}`,
    );
    await expectSettled(project, app);
    const moved = await sendJob(project, "inventory-jobs");
    expect(moved.script).not.toBe(restored.script);
    expect(moved.consumer_id).not.toBe(consumer);
    expect(moved.queue_id).toBe(queue);
    expect(moved.dead_letter_queue).toBe("inventory-failed");
    const detach = cloud.writes.indexOf(`DELETE ${path}`);
    expect(detach).toBeGreaterThanOrEqual(0);
    expect(
      cloud.writes.indexOf(`DELETE /workers/workers/${restored.script}`),
    ).toBeGreaterThan(detach);

    const sender = script(project, "producer");
    cloud.resetRequests();
    await project.destroy(app, ...using(first));
    const deleted = (resource: string) => {
      const index = cloud.writes.indexOf(`DELETE /${resource}`);
      expect(index, resource).toBeGreaterThanOrEqual(0);
      return index;
    };
    const detached = deleted(`queues/${queue}/consumers/${moved.consumer_id}`);
    expect(deleted(`workers/workers/${moved.script}`)).toBeGreaterThan(
      detached,
    );
    expect(deleted(`queues/${replacement}`)).toBeGreaterThan(detached);
    const removed = deleted(`queues/${queue}`);
    expect(removed).toBeGreaterThan(detached);
    expect(removed).toBeGreaterThan(deleted(`workers/workers/${sender.name}`));
    expect(removed).toBeGreaterThan(deleted("tags"));
    expect(cloud.inventory()).toEqual([]);
    expect(project.records()).toEqual([]);
    expect(cloud.unknown).toEqual([]);
  },
);
