import type { RunReporter } from "./run";
import type { ReconcilerEvent } from "./events";
import { randomUUID } from "node:crypto";
import {
  isCredentialSource,
  ResourceOperationPendingError,
  statelessDriver,
  validateParams,
  validateValues,
  type BaseCredentialSource,
  type BaseResource,
  type CredentialRef,
  type NameScope,
  type StatelessDeployContext,
} from "@notation/resource";
import { scrubError } from "@notation/utils";
import {
  getCredentialVersion,
  getCredentialVersions,
  recordSecretStrings,
} from "./credentials";
import { decideSource, readSource, sourceState } from "./sources";
import { ResourceCycleError } from "./cycles";
import { buildDepthLevels } from "./dependency-graph";
import {
  eventContext,
  toEmitStep,
  type ReconcilerEventEmitter,
} from "./events";
import { retryPending, runPendingOperation, reportWait } from "./operations";
import { canPrefetch, prefetchedFor, prefetchSources } from "./prefetch";
import { createStepRunner, runOperation } from "./step-runner";

/**
 * Whether a stateless deploy is about to change something. It decides on each
 * change just before it makes it. A deploy with state decides much earlier.
 */
export function isStatelessChange(event: ReconcilerEvent): boolean {
  return (
    event.event === "reconciler.deploy.decision" && event.decision !== "noop"
  );
}

export async function deployStateless(
  resources: BaseResource[],
  scope: NameScope,
  emit?: ReconcilerEventEmitter,
  reporter?: RunReporter,
) {
  return statelessRun(scope).deploy(resources, emit, reporter);
}

type NativeSources = {
  ids: Set<string>;
  ask: (question: unknown) => Promise<string>;
};

export function statelessRun(scope: NameScope, native?: NativeSources) {
  const executionId = randomUUID();
  const values = new Map<string, unknown>();
  const prepared = new Set<BaseCredentialSource>();
  const prefetched = new Map<BaseCredentialSource, unknown>();
  const step = createStepRunner();

  function sourceContext(source: BaseCredentialSource) {
    return {
      ...scope,
      executionId,
      id: source.id,
      prefetched: prefetched.get(source),
    };
  }

  function read<T>(
    id: string,
    operation: () => Promise<T>,
    wait?: ReturnType<typeof reportWait>,
  ) {
    return runOperation(
      retryPending(
        step,
        id,
        async function* () {
          return await operation();
        },
        undefined,
        undefined,
        wait,
      ),
    );
  }

  async function prepare(resource: BaseCredentialSource) {
    if (prepared.has(resource)) return;

    const params = await resource.getParams();
    await validateParams(resource, params, "deploy");
    const result = native?.ids.has(resource.id)
      ? { revision: await native.ask({ read: resource.id }) }
      : (await readSource(resource, params, sourceContext(resource), undefined))
          .result;
    resource.setOutput(
      decideSource(resource, undefined, params, result).output,
    );
    prepared.add(resource);
  }

  async function load(
    source: BaseCredentialSource,
    name: string,
    version: string,
  ) {
    if (!values.has(version)) {
      const value = native?.ids.has(source.id)
        ? await native.ask({
            load: source.id,
            revision: sourceState(source, source.output)?.revision,
          })
        : await source.loadCredential(
            sourceState(source, source.output),
            sourceContext(source),
          );
      recordSecretStrings(value);
      await validateValues(source, { [name]: value }, "load");
      values.set(version, value);
    }

    return values.get(version);
  }

  async function credential(ref: CredentialRef<unknown>) {
    const source = ref.resource;

    if (
      !isCredentialSource(source) ||
      (!prepared.has(source) && source.getDependencies().length)
    ) {
      throw new Error("Expected a standalone stateless credential source");
    }

    return loadRef(ref);
  }

  async function loadRef(ref: CredentialRef<unknown>) {
    const source = ref.resource;

    if (!isCredentialSource(source) || !statelessDriver(source)) {
      throw new Error("Expected a stateless credential source");
    }

    await prepare(source);
    const name = ref.path[0];
    const version = getCredentialVersion(source, name);

    if (!version) {
      throw new Error(`Missing credential source: ${source.id}.${name}`);
    }

    return load(source, name, version);
  }

  async function deploy(
    resources: BaseResource[],
    emit?: ReconcilerEventEmitter,
    reporter?: RunReporter,
  ) {
    for (const step of await steps(resources, emit, reporter)) {
      await step.apply();
    }
  }

  /** Resolve dependencies and batch source reads once. Deferred writers
   * run only when their owner asks the provider for an initial value. */
  async function steps(
    resources: BaseResource[],
    emit?: ReconcilerEventEmitter,
    reporter?: RunReporter,
  ) {
    const writerInputs = new Set<BaseResource>();
    const nodes = resources.map((resource) => {
      const deploy = statelessDriver(resource);

      if (!deploy) throw new Error(`${resource.id} is stateful`);

      const input =
        typeof deploy === "object" ? deploy.input?.resource : undefined;

      if (input) writerInputs.add(input);

      return { resource, deploy, input };
    });
    const present = new Set(resources);
    const { levels, unordered } = buildDepthLevels(
      nodes,
      ({ resource }) => resource.id,
      ({ resource, input }) => {
        const dependencies = resource.getDependencies();

        // Ordinary consumers need the source's revision before resolving params.
        for (const dep of dependencies) writerInputs.delete(dep);

        if (input) dependencies.push(input);

        return dependencies.flatMap((dep) => {
          const driver = statelessDriver(dep);
          if (typeof driver === "object" && driver.deferred) {
            throw new Error(
              `${dep.id} is initialised by another resource and cannot also supply ${resource.id}`,
            );
          }
          if (!present.has(dep)) {
            if (isCredentialSource(dep) && prepared.has(dep)) return [];

            throw new Error(
              `${resource.id} depends on ${dep.id}, which was declared outside this deployment`,
            );
          }

          return dep.id;
        });
      },
    );

    if (unordered.length) {
      throw new ResourceCycleError(
        `A dependency cycle blocks ${unordered.map(({ resource }) => resource.id).join(", ")}`,
      );
    }

    const sources = resources
      .filter(canPrefetch)
      .filter(
        (source) =>
          !native?.ids.has(source.id) &&
          statelessDriver(source) === "source" &&
          !writerInputs.has(source) &&
          !prepared.has(source),
      );
    const batch = await prefetchSources({
      ...scope,
      resources: sources,
      recordedOutputs: {},
      point: "deploy",
      executionId,
      emit,
    });

    for (const source of sources) {
      prefetched.set(source, prefetchedFor(batch, source).prefetched);
    }

    return levels.flat().flatMap(({ resource, deploy }) => {
      if (typeof deploy === "object" && deploy.deferred) return [];
      return [{ id: resource.id, apply: () => execute(resource, deploy) }];
    });

    async function execute(
      resource: BaseResource,
      deploy: (typeof nodes)[number]["deploy"],
      generate?: () => string,
    ) {
      try {
        await apply(resource, deploy, generate);
        await reporter?.done(resource.id);
      } catch (error) {
        await reporter?.fail(resource.id, error);
        throw error;
      }
    }

    async function apply(
      resource: BaseResource,
      deploy: (typeof nodes)[number]["deploy"],
      generate?: () => string,
    ) {
      const { id, type } = resource;
      let changed = false;
      const events = {
        resource,
        emit: toEmitStep(emit),
        resourceParams: resource.config,
      };
      const report = (decision: "create" | "update" | "noop") =>
        emit?.({
          level: "info",
          event: "reconciler.deploy.decision",
          ...eventContext(resource.group),
          resourceId: id,
          resourceType: type,
          decision,
        });

      if (deploy === "source") {
        if (!isCredentialSource(resource)) {
          throw new Error(`${id} is not a credential source`);
        }

        if (!writerInputs.has(resource)) await prepare(resource);
        await report("noop");
        return;
      }

      const context: StatelessDeployContext = {
        async initialiseSecret(ref, generate) {
          const source = ref.resource;
          const writer = statelessDriver(source);
          if (
            typeof writer !== "object" ||
            !writer.deferred ||
            !isCredentialSource(source)
          ) {
            throw new Error("Expected a deferred secret");
          }
          await execute(source, writer, generate);
          return loadRef(ref);
        },
        async credential({
          $credential: { resource: sourceId, name, version },
        }) {
          const source = resource
            .getDependencies()
            .filter(isCredentialSource)
            .find(
              (dep) =>
                dep.id === sourceId &&
                getCredentialVersion(dep, name) === version,
            );

          if (!source || !version) {
            throw new Error(`Missing credential source: ${sourceId}.${name}`);
          }

          return load(source, name, version);
        },
        async until(observe, confirmed, retryAfterMs = 1000) {
          const value = await read(
            id,
            async () => {
              const result = await observe();

              if (confirmed && !confirmed(result)) {
                throw new ResourceOperationPendingError(
                  `Unconfirmed: ${id}. The provider did not confirm the change.`,
                  { retryAfterMs },
                );
              }

              return result;
            },
            reportWait(events, "read"),
          );
          reporter?.statelessSuccess(id, "read");
          return value;
        },
        async change(kind, write) {
          await report(kind);
          let result: Awaited<ReturnType<typeof write>>;
          await runOperation(
            runPendingOperation(
              step,
              id,
              async (context) => {
                result = await write(context);
              },
              undefined,
              undefined,
              reportWait(events, kind),
            ),
          );
          reporter?.statelessSuccess(id, kind);
          changed = true;
          return result!;
        },
      };

      if (typeof deploy === "function") {
        resource.setOutput(await deploy(context));
      } else {
        if (!isCredentialSource(resource)) {
          throw new Error(`${id} is not a credential source`);
        }

        try {
          if (native?.ids.has(id)) {
            let decision = await native.ask({ write: id });
            if (decision === "input" && deploy.input) {
              const input = await loadRef(deploy.input);
              if (typeof input !== "string") {
                throw new Error(
                  `The input to writer '${id}' is not a string. Choose a source that returns a string.`,
                );
              }
              decision = await native.ask({ input });
            }
            if (decision === "create" || decision === "update") {
              await report(decision);
              changed = true;
            } else if (decision !== "noop") {
              throw new Error(
                `Blood returned no write decision for '${id}'. Check that both CLI versions match.`,
              );
            }
          } else if (generate) {
            await deploy.initialise(context, generate);
          } else {
            await deploy.write(context, async () => {
              if (!deploy.input) {
                throw new Error(`Missing credential input for ${id}`);
              }

              // The deployment graph has already run the input's dependencies.
              return loadRef(deploy.input);
            });
          }
        } catch (error) {
          throw scrubError(error);
        }

        if (changed && prepared.delete(resource)) {
          const versions = getCredentialVersions(resource);
          for (const version of Object.values(versions)) values.delete(version);
        }

        await prepare(resource);
      }

      if (!changed) await report("noop");
    }
  }

  return { credential, deploy, steps, read };
}
