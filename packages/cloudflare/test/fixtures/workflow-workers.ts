// Only type-checked. The tests import its types, so vitest never loads it.
import type * as cf from "@cloudflare/workers-types";
import { $worker, $workflow, type WorkerEnv } from "src/workers";

declare const WorkflowEntrypoint: typeof cf.CloudflareWorkersModule.WorkflowEntrypoint;

type Event<T> = cf.CloudflareWorkersModule.WorkflowEvent<T>;
type Step = cf.CloudflareWorkersModule.WorkflowStep;

type Params = { month: string };

// The class's `env` is the type of a Worker that binds the class's workflow.
export class OrderReport extends WorkflowEntrypoint<
  WorkerEnv<typeof api>,
  Params
> {
  async run(event: Event<Params>, step: Step) {
    await this.env.REPORT.create({ params: { month: event.payload.month } });
    // @ts-expect-error the month is a string
    await this.env.REPORT.create({ params: { month: 12 } });
    return step.do("greet", async () => this.env.GREETING.length);
  }
}

export class Plain extends WorkflowEntrypoint {
  async run(_event: Event<unknown>, _step: Step) {}
}

export const report = $workflow({ id: "order-report", class: OrderReport });
export const plain = $workflow({ id: "plain", class: Plain });

export const api = $worker({
  id: "api",
  compatibilityDate: "2026-10-12",
  bindings: () => ({ REPORT: report, PLAIN: plain, GREETING: "hello" }),
});
