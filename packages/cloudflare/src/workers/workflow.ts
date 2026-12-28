import { getDeclaredIn, perCollection } from "@notation/resource";
import { assertWorkflowId } from "src/id";
import type { WorkflowSchema } from "src/resources/workflows/workflow";
import type { WorkflowClass, WorkflowDeclaration } from "./declaration";

type Params = WorkflowSchema["CreateParams"];
type Retention = NonNullable<Params["DefaultRetention"]>;

export type WorkflowDeclarationConfig<
  Id extends string,
  C extends WorkflowClass,
> = {
  /**
   * Keys the workflow in state. Its name in Cloudflare is
   * `<app>--<stage>--<id>`, which can have at most 64 characters. A change of
   * the id deletes the workflow with its instances, also those that are
   * running, and creates another one. A change of `class` alone keeps the
   * workflow.
   */
  id: Id;
  /**
   * The class that extends `WorkflowEntrypoint`. Pass it by name, such as
   * `class: OrderReport`. The Worker that runs the workflow must export the
   * class under that name.
   */
  class: C;
  /**
   * Starts an instance at each time that a cron expression gives. An
   * expression is in UTC and has five fields, such as `"0 9 * * MON"`.
   */
  schedules?: Params["Schedules"];
  /**
   * `steps` is the most steps that an instance can run, from 1 to 25,000.
   * Without it, the plan's default applies.
   */
  limits?: Params["Limits"];
  /** `limit` is the most instances that can run at once, from 1 to 50,000. */
  concurrency?: Params["Concurrency"];
  /**
   * How long Cloudflare keeps an instance that ended, up to 30 days: a number
   * of milliseconds, or a duration such as `"12 hours"`. The account's
   * default applies to one that is left out.
   */
  retention?: {
    /** For an instance that completed or was terminated. */
    success?: Retention["success_retention"];
    /** For an instance that failed. */
    error?: Retention["error_retention"];
  };
  /**
   * The region that instances run in and store their state in. Cloudflare
   * can't change it, so plan refuses a change.
   */
  jurisdiction?: Params["Jurisdiction"];
};

export type RegisteredWorkflow = {
  className: string;
  /** The params of the `Workflow` resource that don't depend on the Worker. */
  settings: Pick<
    Params,
    "Schedules" | "Limits" | "Concurrency" | "DefaultRetention" | "Jurisdiction"
  >;
};

// `Symbol.for`, so two installed copies of this package share it.
const registration = Symbol.for("@notation/cloudflare/WorkflowDeclaration");

export function registeredWorkflow(
  value: unknown,
): RegisteredWorkflow | undefined {
  return typeof value === "object" && value !== null && registration in value
    ? (value as { [registration]: RegisteredWorkflow })[registration]
    : undefined;
}

const declaredIds = perCollection(
  "@notation/cloudflare/workflowIds",
  () => new Set<string>(),
);

/**
 * Declares a Cloudflare workflow. The Worker that binds it and exports its
 * class runs it. Any other Worker can bind it too, to start its instances. A
 * workflow that no Worker binds isn't deployed.
 * @declaration shared: id; runtime: class
 */
export function $workflow<const Id extends string, C extends WorkflowClass>(
  config: WorkflowDeclarationConfig<Id, C>,
): WorkflowDeclaration<C> {
  assertWorkflowId("$workflow", config.id);
  // The infra build replaces the class with a function of the same name. See
  // `$durableObject`.
  const className = (config.class as { name?: unknown } | undefined)?.name;
  if (typeof className !== "string" || className === "") {
    throw new Error(
      `$workflow({ id: "${config.id}" }) expects class to name a class that its module declares or imports, such as \`class: OrderReport\`. Cloudflare finds the class by the name that the Worker exports it under.`,
    );
  }
  const ids = declaredIds();
  if (ids?.has(config.id)) {
    throw new Error(
      `Duplicate $workflow id "${config.id}": another workflow in this deployment already uses it. Give each workflow a unique id.`,
    );
  }
  ids?.add(config.id);
  const { schedules, limits, concurrency, retention, jurisdiction } = config;
  const declaration = { id: config.id } as unknown as WorkflowDeclaration<C>;
  Object.defineProperty(declaration, registration, {
    value: {
      className,
      settings: {
        ...(schedules && { Schedules: schedules }),
        ...(limits && { Limits: limits }),
        ...(concurrency && { Concurrency: concurrency }),
        ...(retention && {
          DefaultRetention: {
            ...(retention.success !== undefined && {
              success_retention: retention.success,
            }),
            ...(retention.error !== undefined && {
              error_retention: retention.error,
            }),
          },
        }),
        ...(jurisdiction && { Jurisdiction: jurisdiction }),
      },
    } satisfies RegisteredWorkflow,
  });
  return declaration;
}

/** Names a workflow in errors, with its module if known. */
export function describeWorkflow(workflow: WorkflowDeclaration): string {
  const where = getDeclaredIn(workflow)?.path;
  const call = `$workflow({ id: "${workflow.id}" })`;
  return where ? `${call} in ${where}` : call;
}
