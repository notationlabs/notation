import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { expect, it } from "vitest";
import { NodeDurableRuntime, runHoldingDeployment } from "@notation/core";
import {
  getOperationState,
  type ReconcilerEventEmitter,
} from "@notation/reconciler";
import {
  collectResourceGraph,
  diffParams,
  isCredentialSource,
  mapCredentialMarkers,
  ResourceAlreadyExistsError,
  ResourceNotFoundError,
  ResourceOperationPendingError,
  revealSensitive,
  type BaseResource,
  type ResourceOperationContext,
} from "@notation/resource";

type Options = { config?: object };
type Constructor<T extends Options> = new (
  id: string,
  options: T,
) => BaseResource;
type Example<T extends Options> = (prefix: string) => T & {
  config: NonNullable<T["config"]>;
  changed: NonNullable<T["config"]>;
  /** A different mutable value to write outside deploy before checking drift repair. */
  drift?: NonNullable<T["config"]>;
  /**
   * Part of the error with which the resource refuses to be replaced. Deploy
   * must then refuse `changed`, and keep the resource.
   */
  refusesReplace?: string;
  /**
   * How many seconds after a create a read can still miss the resource, even
   * after another read found it. The test waits for that time before it
   * deploys again, as deploy would take the resource for a deleted one.
   */
  createLag?: number;
  /**
   * How many seconds the test waits for a read to show a change, or for an
   * operation that the test calls itself. Defaults to 75.
   */
  timeout?: number;
  /** Set to false when deletion and recreation are unsafe or too slow. */
  recreate?: boolean;
  /**
   * Set to true when a delete leaves the resource as it is, such as a setting
   * that always exists. The test then checks that destroy kept the last value.
   * It can't recreate the resource, and the test file has to put the value back.
   */
  keptOnDelete?: boolean;
  /** Lets deploy lose the data that replacing the subject deletes. */
  approveLoss?: boolean;
  /** Inputs that the provider never returns. */
  writeOnly?: (keyof NonNullable<T["config"]>)[];
};

export function testLifecycle<T extends Options>(
  Resource: Constructor<T>,
  prefix: string,
  example: Example<NoInfer<T>>,
  /** How many milliseconds the provider can take for each change. */
  timeout?: number,
) {
  it(
    "deploys, reconciles and destroys",
    // The test makes several changes, so it can need more than the usual limit.
    { tags: ["lifecycle"], ...(timeout && { timeout: timeout * 4 }) },
    () => runLifecycle(Resource, prefix, example, timeout),
  );
}

type Read = () => Promise<{}>;

// A normal read can see the old value for several seconds. Retry stale
// answers and pending operations, but surface permission and client errors.
async function waitForRead(read: Read, timeout: number, expected?: object) {
  const deadline = Date.now() + timeout;
  for (;;) {
    let delay = 500;
    let actual;
    try {
      actual = await read();
    } catch (error) {
      if (ResourceNotFoundError.is(error)) {
        if (!expected) return;
      } else if (ResourceOperationPendingError.is(error)) {
        delay = Math.max(delay, error.retryAfterMs);
      } else {
        throw error;
      }
      if (Date.now() >= deadline) throw error;
      await sleep(Math.min(delay, deadline - Date.now()));
      continue;
    }
    try {
      if (expected) {
        expect(actual).toMatchObject(expected);
      } else {
        throw new Error("The provider still returns the deleted resource");
      }
      return;
    } catch (error) {
      if (Date.now() >= deadline) throw error;
      await sleep(Math.min(delay, deadline - Date.now()));
    }
  }
}

// Deploy repeats a pending operation with the context of the last attempt. An
// operation that the test calls itself needs the same.
async function settle(
  operation: (context?: ResourceOperationContext) => Promise<void>,
  timeout: number,
) {
  const deadline = Date.now() + timeout;
  let context: ResourceOperationContext | undefined;
  for (;;) {
    try {
      return await operation(context);
    } catch (error) {
      if (!ResourceOperationPendingError.is(error) || Date.now() >= deadline) {
        throw error;
      }
      context = error.callbackContext;
      await sleep(Math.min(error.retryAfterMs, deadline - Date.now()));
    }
  }
}

// A prerequisite such as an SQS queue may support adoption in normal
// deployments. A test must stop before the engine can update that instance.
function protectDependency(resource: BaseResource) {
  const find = resource.find?.bind(resource);
  const conflict = () =>
    new Error(`Refusing to adopt test dependency ${resource.id}`);
  if (find) {
    resource.find = async (params) => {
      await find(params);
      throw conflict();
    };
  }
  const create = resource.create.bind(resource);
  resource.create = async (...args) => {
    try {
      return await create(...args);
    } catch (error) {
      if (ResourceAlreadyExistsError.is(error)) throw conflict();
      throw error;
    }
  };
}

/** Runs the same deployment workflows against the provider client or a fake HTTP API. */
export async function runLifecycle<T extends Options>(
  Resource: Constructor<T>,
  prefix: string,
  example: Example<NoInfer<T>>,
  defaultTimeout = 75_000,
) {
  if (!/^ne2e-[a-z0-9-]+$/.test(prefix)) {
    throw new Error("Expected an ne2e- run prefix");
  }
  const scope = { app: prefix, stage: "e2e" };
  const declare = async (phase: "config" | "changed" | "drift") => {
    let subject!: BaseResource;
    let spec!: ReturnType<Example<T>>;
    const { resources } = await collectResourceGraph(
      () => {
        spec = example(prefix);
        const config = spec[phase];
        if (!config) throw new Error(`Missing ${phase} config`);
        subject = new Resource("subject", { ...spec, config });
      },
      { scope },
    );
    for (const resource of resources) {
      if (isCredentialSource(resource)) continue;
      if (!resource.read || (resource === subject && resource.find)) {
        throw new Error(
          "Use readable resources and a subject that cannot adopt an existing instance",
        );
      }
      if (resource !== subject) protectDependency(resource);
    }
    return { subject, resources, spec };
  };
  type Graph = Awaited<ReturnType<typeof declare>>;
  const initial = await declare("config");
  const timeout = initial.spec.timeout
    ? initial.spec.timeout * 1000
    : defaultTimeout;
  const changed = await declare("changed");
  const dir = mkdtempSync(join(tmpdir(), prefix + "-"));
  const runtime = new NodeDurableRuntime({
    deployment: scope,
    databasePath: join(dir, "state.db"),
  });
  let execution = 0;
  let takenOver = false;
  const observed = new Map<string, Read>();

  // Compare resolved params, since the example can pass an output reference.
  function observable(
    { subject, spec }: Graph,
    params: Record<string, unknown>,
  ) {
    return Object.fromEntries(
      Object.keys(subject.config)
        .filter((name) => {
          const item = subject.schema[name];
          return (
            item?.propertyType === "param" &&
            !item.immutable &&
            !item.sensitive &&
            !spec.writeOnly?.includes(name as keyof NonNullable<T["config"]>)
          );
        })
        .map((name) => [name, params[name]]),
    );
  }

  async function remember(resource: BaseResource) {
    if (isCredentialSource(resource)) return;
    const record = await runtime.state.get(resource.id);
    if (!record || record.lastOperation === "creating") return;
    const key = resource.keyOf(record.output);
    const params = revealSensitive(record.params);
    const read = () => resource.read!(key, undefined, params);
    observed.set(JSON.stringify([resource.id, key]), read);
    return { key, read, params };
  }

  async function deploy(graph: Graph, decision: string) {
    const { resources, subject } = graph;
    // Deploy reads a source, and never creates or changes it.
    const managed = resources.filter((r) => !isCredentialSource(r));
    expect(resources.map((r) => r.id).sort()).toEqual(
      initial.resources.map((r) => r.id).sort(),
    );
    const decisions: string[] = [];
    const emit: ReconcilerEventEmitter = (event) => {
      if (
        event.event === "reconciler.deploy.decision" &&
        managed.some(({ id }) => id === event.resourceId)
      ) {
        decisions.push(`${event.resourceId} ${event.decision}`);
      }
      if (
        event.event === "reconciler.operation.lifecycle" &&
        event.reason === "taken-over"
      ) {
        takenOver = true;
      }
    };
    await runHoldingDeployment({
      workflowId: "deploy",
      executionId: `deploy-${++execution}`,
      resources,
      runtime,
      emit,
      ...(graph.spec.approveLoss && { params: { approval: "all" } }),
    });
    expect(takenOver).toBe(false);
    expect(decisions.sort()).toEqual(
      managed
        .map(
          (r) =>
            `${r.id} ${r === subject || decision === "create" ? decision : "noop"}`,
        )
        .sort(),
    );
    const current = await remember(subject);
    if (!current) throw new Error("Deploy did not record the resource");
    await waitForRead(current.read, timeout, observable(graph, current.params));
    return current;
  }

  async function exercise() {
    const created = await deploy(initial, "create");
    await sleep((initial.spec.createLag ?? 0) * 1000);
    const same = await deploy(await declare("config"), "noop");
    expect(same.key).toEqual(created.key);
    const { subject, spec } = changed;
    const refused = spec.refusesReplace;
    let updated: typeof created;
    if (refused) {
      if (subject.update) {
        throw new Error("Only a resource without an update can refuse changes");
      }
      await expect(deploy(changed, "replace")).rejects.toThrow(refused);
      updated = await deploy(await declare("config"), "noop");
    } else {
      updated = await deploy(changed, subject.update ? "update" : "replace");
    }
    if (subject.update || refused) expect(updated.key).toEqual(created.key);
    if (spec.drift) {
      if (!subject.update) {
        throw new Error("Drift repair needs an update operation");
      }
      const drifted = await declare("drift");
      for (const resource of drifted.resources) {
        if (resource === drifted.subject) continue;
        const record = await runtime.state.get(resource.id);
        if (!record) throw new Error(`Missing dependency ${resource.id}`);
        resource.setOutput(record.output);
      }
      const params: Record<string, unknown> = await drifted.subject.getParams();
      // Deploy adds each generated name from the state record.
      for (const [name, item] of Object.entries(subject.schema)) {
        if (item.propertyType === "param" && item.physicalName) {
          params[name] = updated.params[name];
        }
      }
      const patch = observable(drifted, params);
      // As in a deploy, an update gets only the params that differ.
      const { patch: changes } = diffParams(
        subject.schema,
        updated.params,
        params,
        { canUpdate: true },
      );
      const state = getOperationState(subject);
      // Params only have a marker in place of a secret. Deploy loads the secret
      // right before the call, so a call outside deploy has to do it too.
      const secrets = new Map<string, unknown>();
      for (const source of drifted.resources.filter(isCredentialSource)) {
        const input = await source.getParams();
        secrets.set(source.id, await source.loadCredential(input, {} as any));
      }
      const withSecrets = (value: object) =>
        mapCredentialMarkers(value, ({ $credential }) =>
          secrets.get($credential.resource),
        ) as Record<string, unknown>;
      await settle(
        (context) =>
          subject.update!(
            updated.key,
            withSecrets(changes),
            withSecrets(params),
            state,
            context,
          ),
        timeout,
      );
      // A read can return a value in the form of the config it gets.
      await waitForRead(
        () => subject.read!(updated.key, undefined, params),
        timeout,
        patch,
      );
      await deploy(await declare("changed"), "drift-update");
    }
    if (spec.recreate !== false && !spec.keptOnDelete) {
      const state = getOperationState(subject);
      await settle(
        (context) => subject.delete(updated.key, state, context),
        timeout,
      );
      await waitForRead(updated.read, timeout);
      await deploy(
        await declare(refused ? "config" : "changed"),
        "drift-recreate",
      );
    }
  }

  async function cleanup() {
    try {
      const last = await runtime.state.get(initial.subject.id);
      if (takenOver) {
        throw new Error(
          "Refusing to destroy an instance the test did not create",
        );
      }
      // A prerequisite can have been created even if the subject failed.
      for (const resource of initial.resources) {
        await remember(resource);
      }
      await runHoldingDeployment({
        workflowId: "destroy",
        executionId: "destroy",
        resources: initial.resources,
        runtime,
        params: { approval: "all" },
      });
      expect(await runtime.state.values()).toHaveLength(0);
      const keptKey =
        initial.spec.keptOnDelete && last
          ? JSON.stringify([last.id, initial.subject.keyOf(last.output)])
          : undefined;
      await Promise.all(
        [...observed].map(([key, read]) =>
          waitForRead(
            read,
            timeout,
            key === keptKey ? observable(changed, last!.params) : undefined,
          ),
        ),
      );
    } catch (error) {
      throw new Error(`Cleanup failed for ${prefix}. Check ${dir}.`, {
        cause: error,
      });
    } finally {
      runtime.close();
    }
    rmSync(dir, { recursive: true });
  }

  let failure: unknown;
  try {
    await exercise();
  } catch (error) {
    failure = error;
  }
  try {
    await cleanup();
  } catch (error) {
    if (!failure) throw error;
    const { message } = error as Error;
    throw new AggregateError([failure, error], `${failure}\n${message}`);
  }
  if (failure) throw failure;
}
