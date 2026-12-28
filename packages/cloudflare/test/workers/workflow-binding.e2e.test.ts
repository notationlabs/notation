import { beforeAll, expect, it } from "vitest";
import { api, describeE2e, poll, useProject } from "../e2e";

type CloudflareWorkflow = {
  id: string;
  name: string;
  script_name: string;
  class_name: string;
};

// The tests never start an instance, because Cloudflare bills for them. A
// lookup of an instance that doesn't exist shows whether the binding finds
// the workflow. The schedule first fires in about half a year.
const month = ((new Date().getUTCMonth() + 6) % 12) + 1;
const FOUND_WORKFLOW = "(instance.not_found)";

describeE2e("$workflow", () => {
  const project = useProject();
  const name = `${project.scope}order-report`;
  let workflowId: string;

  const writeWorkflow = (className: string) =>
    project.write(
      "runtime/report.ts",
      `
      import { WorkflowEntrypoint } from "cloudflare:workers";
      import { $workflow } from "@notation/cloudflare/workers";

      export class ${className} extends WorkflowEntrypoint {
        async run(_event, step) {
          return step.do("reply", async () => "done");
        }
      }

      export const report = $workflow({
        id: "order-report",
        class: ${className},
        schedules: [{ cron: "1 2 10 ${month} *" }],
        limits: { steps: 50 },
      });
      `,
    );

  // The two Workers bind each other, and both bind the workflow. The one that
  // exports the class runs it.
  const writeWorker = (id: string, peer: string, className?: string) =>
    project.write(
      `runtime/${id}.ts`,
      `
      import { $worker } from "@notation/cloudflare/workers";
      import { ${peer} } from "./${peer}";
      import { report } from "./report";
      ${className ? `export { ${className} } from "./report";` : ""}

      export const ${id} = $worker({
        id: "${id}",
        compatibilityDate: "2026-10-12",
        bindings: () => ({ PEER: ${peer}, REPORT: report }),
      });

      export default {
        async fetch(_request, env) {
          try {
            await env.REPORT.get("missing");
            return new Response("found an instance");
          } catch (error) {
            return new Response(error.message);
          }
        },
      };
      `,
    );

  async function getWorkflow(): Promise<CloudflareWorkflow | undefined> {
    const response = await api<CloudflareWorkflow>("GET", `/workflows/${name}`);
    if (response.status === 404) return undefined;
    expect(response.errors).toEqual([]);
    return response.result!;
  }

  async function workerName(id: string) {
    const names = await project.workerNames();
    return names.find((found) => found.startsWith(`${project.scope}${id}-`))!;
  }

  async function expectBindings() {
    for (const id of ["api", "web"]) {
      const fetched = await poll(project.url(await workerName(id)), {
        done: ({ body }) => Boolean(body?.includes(FOUND_WORKFLOW)),
      });
      expect(fetched.body, id).toContain(FOUND_WORKFLOW);
    }
  }

  beforeAll(() => {
    writeWorkflow("OrderReport");
    writeWorker("api", "web", "OrderReport");
    writeWorker("web", "api");
    project.write(
      "infra/main.ts",
      `import "../runtime/api"; import "../runtime/web";`,
    );
  });

  it("creates the workflow of a Worker that binds it, and binds it from another Worker", async () => {
    await project.notation("deploy");

    const workflow = await getWorkflow();
    expect(workflow).toMatchObject({
      name,
      class_name: "OrderReport",
      script_name: await workerName("api"),
    });
    workflowId = workflow!.id;
    await expectBindings();
  });

  it("changes nothing in a second deploy", async () => {
    const { nodes } = JSON.parse(await project.notation(["plan", "--json"]));
    expect(
      nodes.filter((node: { decision: string }) => node.decision !== "noop"),
    ).toEqual([]);
  });

  it("keeps the workflow when its class is renamed", async () => {
    writeWorkflow("MonthlyReport");
    writeWorker("api", "web", "MonthlyReport");
    await project.notation("deploy");

    expect(await getWorkflow()).toMatchObject({
      id: workflowId,
      class_name: "MonthlyReport",
    });
    await expectBindings();
  });

  it("keeps the workflow when another Worker exports the class", async () => {
    writeWorker("api", "web");
    writeWorker("web", "api", "MonthlyReport");
    await project.notation("deploy");

    expect(await getWorkflow()).toMatchObject({
      id: workflowId,
      script_name: await workerName("web"),
    });
    await expectBindings();
  });

  it("deletes the workflow and the Workers on destroy", async () => {
    await project.notation("destroy");

    expect(await getWorkflow()).toBeUndefined();
    expect(await project.workerNames()).toEqual([]);
  });
});
