import { UnapprovedLoss } from "./approval";
import type {
  BaseResource,
  ResourceGroupId,
  ResourceType,
} from "@notation/resource";
import {
  isCreatingRecord,
  publicUrlsById,
  type StateNode,
  type StateBackend,
} from "@notation/state";
import type { NodeOutcome } from "./durable/graph";
import {
  eventContext,
  type ReconcilerEventEmitter,
  type ResourceResult,
  type RunResult,
  type OperationWaitingEvent,
} from "./events";
import { getErrorDetails } from "./operations/operation.types";
import { messageScrubber } from "./sensitive";

type Entry = {
  id: string;
  resourceType: ResourceType;
  group?: ResourceGroupId;
  resource?: BaseResource;
  initial?: StateNode;
  start?: number;
  action?: ResourceResult["action"];
  ignoredDrift?: Set<string>;
  wait?: OperationWaitingEvent;
  error?: ResourceResult["error"];
  deleted?: boolean;
  created?: boolean;
  kept?: boolean;
  retiredDeleted?: boolean;
  outcome?: NodeOutcome;
  result?: ResourceResult;
};

const completed = {
  create: "created",
  update: "updated",
  replace: "replaced",
  delete: "deleted",
} as const;

/** One reporter per invocation, outside the durable workflow and its retries. */
export class RunReporter {
  private readonly began = Date.now();
  private readonly entries = new Map<string, Entry>();
  private records?: StateNode[];
  private state?: StateBackend;
  private started = false;
  private closed = false;

  constructor(
    readonly workflow: RunResult["workflow"],
    private readonly send: ReconcilerEventEmitter,
  ) {}

  async start(resources: BaseResource[], state?: StateBackend) {
    this.state = state;
    const records = await state?.values();
    this.records = records;
    const saved = new Set(records?.map((node) => node.id));
    for (const resource of resources) {
      const { id, type, group } = resource;
      if (this.workflow === "destroy" && !saved.has(id)) continue;
      this.entries.set(id, {
        id,
        resourceType: type,
        resource,
        ...eventGroup(group),
      });
    }
    for (const record of records ?? []) {
      const { id, type, group } = record;
      const entry = this.entries.get(id);
      if (entry) {
        entry.initial = record;
      } else {
        this.entries.set(id, {
          id,
          resourceType: type as ResourceType,
          initial: record,
          ...eventGroup(group),
        });
      }
    }
    this.started = true;
    await this.send({
      ...eventContext(),
      event: "reconciler.run.started",
      level: "info",
      workflow: this.workflow,
      total: this.entries.size,
    });
  }

  setRecords(records: StateNode[]) {
    this.records = records;
  }

  emit: ReconcilerEventEmitter = async (event) => {
    if (this.closed) return;
    const entry =
      "resourceId" in event ? this.entries.get(event.resourceId) : undefined;
    if (entry && !entry.result) {
      entry.start ??= Date.now();
      if (event.event === "reconciler.deploy.decision") {
        const decision = event.decision;
        if (event.ignoredDrift) {
          entry.ignoredDrift ??= new Set();
          for (const field of event.ignoredDrift) entry.ignoredDrift.add(field);
        }
        if (decision === "replace" || decision === "drift-replace") {
          entry.action = "replace";
        } else if (decision === "create" || decision === "drift-recreate") {
          entry.action =
            entry.deleted || entry.action === "replace" ? "replace" : "create";
        } else if (decision !== "noop") {
          entry.action ??= "update";
        }
      } else if (event.event === "reconciler.operation.waiting") {
        entry.wait = event;
      } else if (event.event === "reconciler.orphan-deletion.skipped") {
        entry.kept = true;
        for (const id of event.keptDependencies) {
          const dependency = this.entries.get(id);
          if (dependency) dependency.kept = true;
        }
      } else if (
        event.event === "reconciler.operation.lifecycle" &&
        event.reason === "retired"
      ) {
        if (event.operation === "delete" && event.status === "success") {
          entry.retiredDeleted = true;
        }
      } else if (event.event === "reconciler.operation.lifecycle") {
        const { operation, status } = event;
        if (status === "start" || status === "success" || status === "skip") {
          entry.wait = undefined;
          entry.error = undefined;
        }
        if (operation === "delete") entry.action ??= "delete";
        if (operation === "rotate") entry.action ??= "update";
        if (status === "success" && operation === "delete") {
          entry.deleted = true;
        }
        if (status === "success" && operation === "create") {
          entry.created = true;
        }
        if (status === "error") {
          entry.error = {
            message: event.errorMessage ?? "Operation failed",
            ...(event.errorCall ? { call: event.errorCall } : {}),
          };
        }
      }
    }
    await this.send({ ...eventContext(entry?.group), ...event });
  };

  statelessSuccess(id: string, operation: "read" | "create" | "update") {
    const entry = this.entries.get(id);
    if (!entry) return;
    entry.wait = undefined;
    if (operation === "create") entry.created = true;
  }

  async fail(id: string, error: unknown) {
    const entry = this.entries.get(id);
    if (!entry || entry.result || this.closed) return;
    const current = await this.state?.get(id);
    if (entry.result || this.closed) return;
    entry.outcome = { status: "failed", error };
    await this.failed(entry, error, current);
  }

  /** Says that destroy leaves the current copy of a resource. */
  keep(id: string) {
    const entry = this.entries.get(id);
    if (entry) entry.kept = true;
  }

  record(id: string, outcome: NodeOutcome) {
    const entry = this.entries.get(id);
    if (entry && !entry.result) entry.outcome = outcome;
  }

  async done(id: string, deletion = false) {
    const entry = this.entries.get(id);
    if (!entry || entry.result || this.closed) return;
    if (deletion && entry.initial) entry.action ??= "delete";
    entry.outcome = { status: "done" };
    await this.publish(
      entry,
      entry.action ? completed[entry.action] : "unchanged",
    );
  }

  private async publish(
    entry: Entry,
    outcome: ResourceResult["outcome"],
    details: Partial<ResourceResult> = {},
  ) {
    const { id, resourceType, group, action, start } = entry;
    const row = {
      resourceType,
      ...eventGroup(group),
      durationMs: start === undefined ? 0 : Date.now() - start,
      ...(action ? { action } : {}),
      ...(entry.ignoredDrift ? { ignoredDrift: [...entry.ignoredDrift] } : {}),
      outcome,
      ...details,
    };
    entry.result = { id, ...row };
    await this.send({
      ...eventContext(),
      event: "reconciler.resource.finished",
      level:
        outcome === "failed" || outcome === "needs-approval" ? "error" : "info",
      resourceId: id,
      ...row,
    });
  }

  private async failed(entry: Entry, error: unknown, current?: StateNode) {
    const { resource, initial, wait, action } = entry;
    if (error instanceof UnapprovedLoss) {
      await this.publish(entry, "needs-approval", {
        deletes: error.deletes,
        replace: error.replace,
        ...(action === "replace" ? { oldCopy: "kept" } : {}),
      });
      return;
    }
    if (!entry.error) {
      const scrub = messageScrubber(
        resource?.schema ?? {},
        initial?.params,
        initial?.output,
        current?.params,
        current?.output,
        resource?.config,
        resource?.output,
      );
      const { errorMessage, errorCall } = getErrorDetails(error, scrub);
      entry.error = {
        message: errorMessage!,
        ...(errorCall ? { call: errorCall } : {}),
      };
    }
    const exists = this.records
      ? Boolean(current && !isCreatingRecord(current))
      : Boolean(entry.created || resource?.output);
    const oldKept =
      !entry.deleted &&
      Boolean(
        current?.retired?.length ||
        (initial && current && !entry.created && !current.needsRead),
      );
    await this.publish(entry, "failed", {
      error: {
        ...entry.error,
        ...(wait?.cause ? { cause: wait.cause } : {}),
        ...(wait?.advice ? { advice: wait.advice } : {}),
      },
      ...(resource?.declaredAt ? { declaredAt: resource.declaredAt } : {}),
      exists,
      ...(action === "replace"
        ? { oldCopy: oldKept ? "kept" : "deleted" }
        : {}),
    });
  }

  async finish(status: RunResult["status"], error?: unknown) {
    if (!this.started) await this.start([]);
    this.closed = true;
    const records = new Map(this.records?.map((record) => [record.id, record]));
    const urls = publicUrlsById(this.records ?? []);
    for (const entry of this.entries.values()) {
      const { resource, id, outcome, initial } = entry;
      if (!this.records && resource?.output && resource.publicUrls) {
        const addresses = resource.publicUrls({
          params: resource.output,
          output: resource.output,
        });
        if (addresses.length) urls[id] = addresses;
      }
      if (entry.result) continue;
      if (outcome?.status === "failed") {
        await this.failed(entry, outcome.error, records.get(id));
      } else if (entry.kept) {
        await this.publish(
          entry,
          "kept",
          entry.retiredDeleted ? { oldCopy: "deleted" } : {},
        );
      } else if (
        outcome?.status === "blocked" ||
        (status === "failed" && !outcome)
      ) {
        const needs =
          outcome?.status === "blocked"
            ? outcome.after
            : (resource
                ?.getDependencies()
                .map((dep) => dep.id)
                .filter(
                  (dep) => this.entries.get(dep)?.outcome?.status !== "done",
                ) ?? []);
        await this.publish(entry, "not-run", { needs });
      } else {
        if (initial && !records.has(id) && !resource?.output) {
          entry.action ??= "delete";
        }
        await this.publish(
          entry,
          entry.action ? completed[entry.action] : "unchanged",
        );
      }
    }
    const resources = [...this.entries.values()].map((entry) => entry.result!);
    const result: RunResult = {
      workflow: this.workflow,
      status,
      durationMs: Date.now() - this.began,
      resources,
      urls,
      created: 0,
      updated: 0,
      replaced: 0,
      deleted: 0,
      kept: 0,
      unchanged: 0,
      failed: 0,
      "needs-approval": 0,
      "not-run": 0,
    };
    for (const resource of resources) result[resource.outcome]++;
    if (
      status === "failed" &&
      result.failed === 0 &&
      result["needs-approval"] === 0
    ) {
      let message = getErrorDetails(error).errorMessage!;
      for (const { resource, initial } of this.entries.values()) {
        if (resource) {
          message = messageScrubber(
            resource.schema,
            resource.config,
            resource.output,
            initial?.params,
            initial?.output,
          )(message);
        }
      }
      result.error = { message };
    }
    await this.send({
      ...eventContext(),
      level: status === "ok" ? "info" : "error",
      event: "reconciler.run.finished",
      ...result,
    });
    return result;
  }
}

function eventGroup(group?: ResourceGroupId | null) {
  return group ? { group: { type: group.type, id: group.id } } : {};
}

export async function reportRun(
  workflow: RunResult["workflow"],
  emit: ReconcilerEventEmitter,
  execute: (run: RunReporter) => Promise<unknown>,
): Promise<RunResult> {
  const run = new RunReporter(workflow, emit);
  try {
    await execute(run);
  } catch (error) {
    await run.finish("failed", error);
    throw error;
  }
  return run.finish("ok");
}
