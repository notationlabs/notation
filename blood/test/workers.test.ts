import { expect, test } from "vitest";
import { engines, expectSettled, using } from "./helpers/checks";
import { Project } from "./helpers/project";

const handler = 'export default {fetch() {return new Response("ok")}}';

function script(project: Project, id: string) {
  const record = project.records().find((r) => r.id === `worker:${id}`)!;
  const worker = project.cloud.workers.get(String(record.output.ScriptName))!;
  expect(worker.version?.id).toBeTruthy();
  expect(record.output.VersionId).toBe(worker.version!.id);
  expect(record.params.Bindings).toEqual(worker.version!.bindings);
  return worker;
}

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
    expect(api.version!.modules).toMatchObject([
      {
        name: "api.mjs",
        content_base64: Buffer.from(handler).toString("base64"),
      },
    ]);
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
    script_name: owner.name,
    class_name: cls,
    scriptVersion: owner.version!.id,
    schedules: [{ cron: "5 9 * * MON" }, { cron: "10 4 * * FRI" }],
    limits: { steps: 50 },
    concurrency: { limit: 3 },
    default_retention: { success_retention: "12 hours" },
  });
  expect(
    project.records().find((r) => r.id === "workflow:report"),
  ).toMatchObject({
    params: {
      ScriptName: owner.name,
      ClassName: cls,
      ScriptVersionId: owner.version!.id,
    },
    dependsOn: [`worker:${host}`],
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
  "recover a Worker that %s created without a version",
  async (first) => {
    await using project = await Project.create();
    const { cloud } = project;
    const second = first === "blood" ? "typescript" : "blood";
    await modules(project, "api");
    cloud.refuse = ({ name }) =>
      name.endsWith("/versions")
        ? {
            status: 400,
            body: JSON.stringify({
              success: false,
              errors: [
                {
                  code: 10068,
                  message:
                    "The uploaded script has no registered event handlers. Please visit the following website for more information: https://developers.cloudflare.com/workers/runtime-apis/handlers/.",
                },
              ],
            }),
          }
        : undefined;
    await expect(project.deploy(app, ...using(first))).rejects.toThrow(
      /no registered event handlers/,
    );
    expect(cloud.workers.size).toBe(1);
    const [empty] = cloud.workers.values();
    expect(empty!.version).toBeUndefined();
    expect(cloud.workflows.size).toBe(0);
    cloud.refuse = undefined;
    await project.deploy(app, ...using(second));
    expect(cloud.workers.get(empty!.name)).toBe(empty);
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
        ? {
            status: 400,
            body: JSON.stringify({
              success: false,
              errors: [{ code: 10002, message: "workflows.api.error.body" }],
            }),
          }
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
    found.schedules = [];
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
  },
);
