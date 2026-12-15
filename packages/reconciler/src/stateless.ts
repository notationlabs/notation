import { randomUUID } from "node:crypto";
import {
  isCredentialSource,
  ResourceOperationPendingError,
  statelessDriver,
  validateParams,
  validateValues,
  type BaseResource,
  type NameScope,
} from "@notation/resource";
import { getCredentialVersion, recordSecretStrings } from "./credentials";
import { decideSource, readSource, sourceState } from "./sources";
import { ResourceCycleError } from "./cycles";
import { buildDepthLevels } from "./dependency-graph";
import type { ReconcilerEventEmitter } from "./events";
import { retryPending, runPendingOperation } from "./operations";
import { createStepRunner, runOperation } from "./step-runner";

export async function deployStateless(
  resources: BaseResource[],
  scope: NameScope,
  emit?: ReconcilerEventEmitter,
) {
  const nodes = resources.map((resource) => {
    const deploy = statelessDriver(resource);

    if (!deploy) throw new Error(`${resource.id} is stateful`);

    return { resource, deploy };
  });
  const present = new Set(resources);
  const { levels, unordered } = buildDepthLevels(
    nodes,
    ({ resource }) => resource.id,
    ({ resource }) => {
      return resource.getDependencies().map((dep) => {
        if (!present.has(dep)) {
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

  const step = createStepRunner();
  const executionId = randomUUID();
  const values = new Map<string, unknown>();

  for (const { resource, deploy } of levels.flat()) {
    const { id, type } = resource;
    let changed = false;
    const report = (decision: "create" | "update" | "noop") =>
      emit?.({
        level: "info",
        event: "reconciler.deploy.decision",
        resourceId: id,
        resourceType: type,
        decision,
      });

    if (deploy === "source") {
      if (!isCredentialSource(resource)) {
        throw new Error(`${id} is not a credential source`);
      }

      const params = await resource.getParams();
      await validateParams(resource, params, "deploy");
      const { result } = await readSource(
        resource,
        params,
        { ...scope, executionId, id },
        undefined,
      );
      resource.setOutput(
        decideSource(resource, undefined, params, result).output,
      );
      await report("noop");
      continue;
    }

    const output = await deploy({
      async credential({ $credential: { resource: sourceId, name, version } }) {
        const source = resource
          .getDependencies()
          .find((dep) => dep.id === sourceId);

        if (
          !source ||
          !isCredentialSource(source) ||
          !version ||
          getCredentialVersion(source, name) !== version
        ) {
          throw new Error(`Missing credential source: ${sourceId}.${name}`);
        }

        if (!values.has(version)) {
          const value = await source.loadCredential(
            sourceState(source, source.output),
            { ...scope, executionId, id: sourceId },
          );
          recordSecretStrings(value);
          await validateValues(source, { [name]: value }, "load");
          values.set(version, value);
        }

        return values.get(version);
      },
      until(read, confirmed, retryAfterMs = 1000) {
        return runOperation(
          retryPending(step, id, async function* () {
            const result = await read();

            if (confirmed && !confirmed(result)) {
              throw new ResourceOperationPendingError(
                `Unconfirmed: ${id}. The provider did not confirm the change.`,
                { retryAfterMs },
              );
            }

            return result;
          }),
        );
      },
      async change(kind, write) {
        await report(kind);
        let result: Awaited<ReturnType<typeof write>>;
        await runOperation(
          runPendingOperation(step, id, async (context) => {
            result = await write(context);
          }),
        );
        changed = true;
        return result!;
      },
    });
    resource.setOutput(output);

    if (!changed) await report("noop");
  }
}
