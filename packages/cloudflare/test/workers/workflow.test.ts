import {
  afterEach,
  beforeEach,
  describe,
  expect,
  expectTypeOf,
  it,
  vi,
} from "vitest";
import type * as cf from "@cloudflare/workers-types";
import { setConfigFile } from "@notation/core";
import { collectResourceGraph, declaredIn } from "@notation/resource";
import {
  $worker,
  $workflow,
  isWorkerGroup,
  type WorkerEnv,
  type WorkerGroup,
} from "src/workers";
import * as runtime from "src/workers/runtime";
import type * as fixture from "../fixtures/workflow-workers";

const compatibilityDate = "2026-10-12";

// Stands in for a class that extends WorkflowEntrypoint.
class OrderReport {}

const inWorker = <T>(declaration: T, id: string, exports: string[] = []): T =>
  declaredIn(declaration, `runtime/${id}.ts`, "worker", {
    exports,
    starExports: [],
  });
const inModule = <T>(declaration: T, file: string): T =>
  declaredIn(declaration, file, "workflow");

const collect = (evaluate: () => unknown, app = "shop") =>
  collectResourceGraph(evaluate, { scope: { app, stage: "dev" } });

async function groups(evaluate: () => unknown) {
  const graph = await collect(evaluate);
  return Object.fromEntries(
    graph.resourceGroups
      .filter(isWorkerGroup)
      .map((group) => [group.id, group]),
  ) as Record<string, WorkerGroup>;
}

/** Declares a Worker that binds each workflow in `bindings`. */
const declareWorker = (id: string, bindings: any, exports?: string[]) =>
  inWorker(
    $worker({ id, compatibilityDate, bindings: () => bindings }),
    id,
    exports,
  );

beforeEach(() => {
  setConfigFile("/some/project/notation.config.ts");
  vi.stubEnv("CLOUDFLARE_ACCOUNT_ID", "acc");
});
afterEach(() => {
  setConfigFile(undefined);
  vi.unstubAllEnvs();
});

describe("$workflow", () => {
  it("fails for a class that isn't a name, which the infra build gives no name", () => {
    const unnamed = (() => () => {})();
    expect(() =>
      $workflow({ id: "order-report", class: unnamed as any }),
    ).toThrow(
      `$workflow({ id: "order-report" }) expects class to name a class that its module declares or imports`,
    );
  });

  it("fails for an id that Cloudflare doesn't allow in the name", () => {
    expect(() => $workflow({ id: "order report", class: OrderReport })).toThrow(
      `Invalid $workflow id "order report"`,
    );
  });

  it("fails for two workflows with the same id", async () => {
    await expect(
      collect(() => {
        $workflow({ id: "order-report", class: OrderReport });
        $workflow({ id: "order-report", class: OrderReport });
      }),
    ).rejects.toThrow(`Duplicate $workflow id "order-report"`);
  });

  it("fails when the name is too long for Cloudflare", async () => {
    await expect(
      collect(() => {
        const report = $workflow({ id: "r".repeat(60), class: OrderReport });
        declareWorker("api", { REPORT: report }, ["OrderReport"]);
      }),
    ).rejects.toThrow("which has 71 characters. Cloudflare allows 64");
  });
});

describe("a Worker that binds a workflow", () => {
  it("runs the workflow when its module exports the class", async () => {
    const { api } = await groups(() => {
      const report = $workflow({
        id: "order-report",
        class: OrderReport,
        schedules: [{ cron: "0 9 * * MON" }],
        limits: { steps: 50 },
        concurrency: { limit: 3 },
        retention: { success: "12 hours", error: 60_000 },
        jurisdiction: "eu",
      });
      // Bound under two names, it is still one workflow.
      declareWorker("api", { REPORT: report, AGAIN: report }, ["OrderReport"]);
    });

    const binding = {
      type: "workflow",
      workflow_name: "shop--dev--order-report",
      class_name: "OrderReport",
    };
    expect(api!.script.config.Bindings).toEqual([
      { ...binding, name: "REPORT" },
      { ...binding, name: "AGAIN" },
    ]);
    expect(api!.workflows).toHaveLength(1);
    const [workflow] = api!.workflows;
    expect(workflow!.id).toBe("cloudflare:workflow:order-report");
    expect(workflow!.config).toEqual({
      WorkflowName: "shop--dev--order-report",
      ClassName: "OrderReport",
      Schedules: [{ cron: "0 9 * * MON" }],
      Limits: { steps: 50 },
      Concurrency: { limit: 3 },
      DefaultRetention: {
        success_retention: "12 hours",
        error_retention: 60_000,
      },
      Jurisdiction: "eu",
    });
    expect(workflow!.getDependencies()).toEqual([api!.script]);
    expect(api!.script.getDependencies()).not.toContain(workflow);
  });

  it("leaves out the settings that the declaration doesn't set", async () => {
    const { api } = await groups(() => {
      const report = $workflow({ id: "order-report", class: OrderReport });
      declareWorker("api", { REPORT: report }, ["OrderReport"]);
    });
    expect(api!.workflows[0]!.config).toEqual({
      WorkflowName: "shop--dev--order-report",
      ClassName: "OrderReport",
    });
  });

  it("binds the workflow of another Worker, and waits for that Worker", async () => {
    const { api, web } = await groups(() => {
      const report = $workflow({ id: "order-report", class: OrderReport });
      declareWorker("web", { REPORT: report });
      declareWorker("api", { REPORT: report }, ["OrderReport"]);
    });

    expect(web!.workflows).toEqual([]);
    expect(web!.script.getDependencies()).toContain(api!.script);
    web!.code.setOutput({ filePath: "a", sourceSha256: "a", fileSha256: "a" });
    api!.script.setOutput({ ScriptName: "shop--dev--api-1a2b3c4d" } as any);
    expect((await web!.script.getParams()).Bindings).toEqual([
      {
        type: "workflow",
        name: "REPORT",
        workflow_name: "shop--dev--order-report",
        class_name: "OrderReport",
        script_name: "shop--dev--api-1a2b3c4d",
      },
    ]);
  });

  it("fails when no Worker that binds the workflow exports the class", async () => {
    await expect(
      collect(() => {
        const report = inModule(
          $workflow({ id: "order-report", class: OrderReport }),
          "runtime/order-report.ts",
        );
        declareWorker("api", { REPORT: report });
      }),
    ).rejects.toThrow(
      `runtime/api.ts doesn't export OrderReport, the class of $workflow({ id: "order-report" }) in runtime/order-report.ts, which the Worker "api" binds as REPORT. Export the class from the Worker's module under that name, as Cloudflare finds the class by its export name, or from the module of another Worker that binds the workflow.`,
    );
  });

  it("fails when two Workers export the class", async () => {
    await expect(
      collect(() => {
        const report = $workflow({ id: "order-report", class: OrderReport });
        declareWorker("api", { REPORT: report }, ["OrderReport"]);
        declareWorker("web", { REPORT: report }, ["OrderReport"]);
      }),
    ).rejects.toThrow(
      `The Workers "api" and "web" each export OrderReport and bind $workflow({ id: "order-report" }), so each would run the workflow. Export the class from one of them. The others then bind the workflow on that Worker.`,
    );
  });

  it("doesn't deploy a workflow that no Worker binds", async () => {
    const graph = await collect(() => {
      $workflow({ id: "order-report", class: OrderReport });
      declareWorker("api", {}, ["OrderReport"]);
    });
    expect(graph.resources.map(({ id }) => id)).not.toContain(
      "cloudflare:workflow:order-report",
    );
  });
});

describe("the type of a workflow in env", () => {
  it("has the params of the class, also in a class whose env is the Worker's", () => {
    type Env = WorkerEnv<typeof fixture.api>;
    expectTypeOf<Env["REPORT"]>().toEqualTypeOf<
      cf.Workflow<{ month: string }>
    >();
    expectTypeOf<Env["PLAIN"]>().toEqualTypeOf<cf.Workflow<unknown>>();
    expectTypeOf<Env["GREETING"]>().toEqualTypeOf<string>();
  });
});

it("declares nothing in a Worker's bundle", () => {
  expect(runtime.$workflow({ id: "order-report", class: OrderReport })).toEqual(
    { id: "order-report" },
  );
});
