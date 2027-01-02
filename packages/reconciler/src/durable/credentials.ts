import {
  credentialMarker,
  isCredentialMarker,
  isCredentialSource,
  validateValues,
  type BaseResource,
  type CredentialMarker,
} from "@notation/resource";
import {
  isCreatingRecord,
  VersionConflict,
  type StateNode,
} from "@notation/state";
import {
  credentialKey,
  findCredentialConsumers,
  getCredentialsToMint,
  getCredentialVersion,
  deferUnobtainable,
  holdCredential,
  holdsCredential,
  getOperationState,
  recordSecretStrings,
  replaceLostCredential,
} from "../credentials";
import {
  emitLifecycleEvent,
  emitErrorEvent,
  toPersistedState,
} from "../operations";
import { getDependencyIds } from "../plan";
import type { CredentialTarget } from "../overrides";
import { messageScrubber, scrubCallError } from "../sensitive";
import {
  UnobtainableCredentialError,
  unobtainableCredential,
} from "../unobtainable-credential";
import { loadSourceCredential } from "./source";
import { openStateSession, type ResourceStateSession } from "./reconcile";
import { durableEmitter, type DurableStepRunner } from "./step";
import type { DeployContext } from "./types";

type RecordedSession = Extract<ResourceStateSession, { node: StateNode }>;

/**
 * Gets a new value for each credential of `resource` that needs one, before
 * deploy reaches the resources that take it:
 *
 * 1. Each credential that `--credential` names takes the value of its
 *    variable. Deploy treats the value as new, so every resource that takes
 *    the credential is updated.
 * 2. Each other credential that needs a value is rotated. See
 *    `getCredentialsToMint` for when a credential needs one. A credential
 *    whose value deploy still holds needs none, and a credential without
 *    `rotate` fails the deploy.
 *
 * The new version is recorded at once, as a rotation revokes the value
 * before it. The write keeps the edges that the record has. The operation
 * of the resource writes its edges in code once it succeeds. A dry run
 * changes nothing.
 *
 * Returns the session with the record that these writes left.
 */
export async function* mintNeededCredentials(
  step: DurableStepRunner,
  opts: DeployContext,
  session: RecordedSession,
  resource: BaseResource,
  /**
   * Set when an earlier node of this deploy has applied the `--credential`
   * flags of the resource, as for the `full-decide` node of a placeholder
   * that its first node did not keep. Each flag sets the value once.
   */
  repeat: boolean,
): AsyncGenerator<any, RecordedSession, any> {
  let current = session;
  const passed = (opts.overrides?.credential ?? []).filter(
    (target) => target.id === resource.id,
  );
  if (!opts.dryRun && !repeat) {
    for (const target of passed) {
      const scope = step.scope(`credential-passed:${target.name}`);
      const version = yield* applyPassedCredential(
        scope,
        opts,
        resource,
        target,
      );
      current = yield* recordCredential(
        current,
        resource,
        target.name,
        version,
      );
    }
  }

  const consumers = findCredentialConsumers(resource, opts.resources);
  if (consumers.length === 0) return current;
  const output = current.node.output;
  // A value that deploy still holds reaches each consumer without a new one,
  // as when the create of a cycle's placeholder returned it.
  const needed = yield* step.run("credentials:needed", async () =>
    (
      await getCredentialsToMint(
        resource,
        output,
        await Promise.all(
          consumers.map(async (consumer) => ({
            resource: consumer,
            record: await opts.state.get(consumer.id),
          })),
        ),
        opts.recordedOutputs,
      )
    )
      .filter(({ name }) => !holdsRecordedVersion(output, name))
      .map(({ name, consumer, reason }) => ({
        name,
        consumer: consumer.id,
        reason,
      })),
  );
  for (const { name, consumer, reason } of needed) {
    if (passed.some((target) => target.name === name)) continue;
    if (!resource.rotate?.[name]) {
      throw new UnobtainableCredentialError(
        [
          unobtainableCredential({
            consumer: consumers.find((candidate) => candidate.id === consumer)!,
            producer: resource,
            name,
            reason,
            record: current.node,
            deploymentId: opts.state.deploymentId,
          }),
        ],
        opts.overrides,
      );
    }
    if (opts.dryRun) continue;
    const scope = step.scope(`credential:${name}`);
    const version = yield* rotateStep(scope, opts, resource, name);
    current = yield* recordCredential(current, resource, name, version);
  }
  return current;
}

/** Whether deploy holds the value of the version that `output` records. */
function holdsRecordedVersion(
  output: Record<string, unknown>,
  name: string,
): boolean {
  const marker = output[name];
  return (
    isCredentialMarker(marker) && holdsCredential(marker.$credential.version)
  );
}

/**
 * Makes sure that deploy holds the value of each credential in `markers`,
 * the credentials that an operation of `consumer` is about to receive. The
 * operation takes the version that the producer's output holds now. Deploy
 * holds no value for a credential that was made in an earlier deploy, or in
 * an earlier delivery of this one.
 *
 * 1. A source's credential is loaded with `loadCredential`. Its version
 *    stays the same.
 * 2. A credential with a `rotate` operation is rotated, and the new version
 *    is written to the record of its resource. The resources that took the
 *    credential before are updated by their `refresh` nodes.
 *
 * Any other credential fails the operation that receives it, when the
 * operation runs. See `deferUnobtainable`.
 *
 * Returns whether a credential needed a rotation. Without `mayRotate`, it
 * rotates nothing, and returns `true` at the first credential that needs a
 * rotation.
 */
export async function* obtainCredentials(
  step: DurableStepRunner,
  opts: DeployContext,
  consumer: BaseResource,
  markers: readonly CredentialMarker[],
  mayRotate: boolean,
): AsyncGenerator<any, boolean, any> {
  let rotated = false;
  const seen = new Set<string>();
  for (const { $credential } of markers) {
    const { resource: id, name } = $credential;
    if (seen.has(credentialKey($credential))) continue;
    seen.add(credentialKey($credential));
    const producer = opts.resources.find((candidate) => candidate.id === id);
    if (!producer) {
      throw new Error(
        `${consumer.id} takes the credential ${name} of ${id}, which is not declared`,
      );
    }
    // An earlier `obtain` node, or a redelivery of the decision, can leave
    // the producer with a newer version than `markers` name.
    const base = step.scope(`credential:${encodeURIComponent(id)}:${name}`);
    const held = () => holdsCredential(getCredentialVersion(producer, name));
    // Recorded, because the steps below must run again on replay, when the
    // value that they obtained is already in memory.
    const needed = yield* base.run("needed", () => !held());
    const rotations = opts.applied?.[base.prefix];
    if (!needed) {
      if (held() || (opts.applied && !rotations)) continue;
    }
    if (isCredentialSource(producer)) {
      // Without events when the first delivery had the value, as a later
      // replay that has it again skips the load.
      yield* loadSourceCredential(
        base,
        needed ? opts : { ...opts, emit: undefined },
        producer,
      );
      continue;
    }
    if (!producer.rotate?.[name]) {
      // The operation throws this error when it reveals the credential. An
      // operation replayed from the journal reveals nothing, so a redelivery
      // does not fail for a value that it no longer needs.
      const session = yield* openStateSession(base, opts, producer);
      deferUnobtainable(
        consumer,
        id,
        name,
        new UnobtainableCredentialError(
          [
            unobtainableCredential({
              consumer,
              producer,
              name,
              reason: "not-held",
              record: session.node,
              deploymentId: opts.state.deploymentId,
            }),
          ],
          opts.overrides,
        ),
      );
      continue;
    }
    if (!mayRotate) return true;

    rotated = true;
    // A redelivery in a new process finds the version of an earlier attempt
    // in the journal, without its value, so it rotates again. Once the apply
    // graph has finished, it only replays the attempts.
    const lost = [getCredentialVersion(producer, name)];
    for (let attempt = 0; ; attempt += 1) {
      const scope = base.scope(String(attempt));
      const version = yield* rotateStep(scope, opts, producer, name);
      // Before the check below, so that every attempt replays its steps.
      const session = yield* openStateSession(scope, opts, producer);
      if (session.node && !isCreatingRecord(session.node)) {
        try {
          yield* recordCredential(session, producer, name, version);
        } catch (error) {
          // This delivery may have changed the record since an earlier one
          // read it. The next attempt records a newer version anyway.
          if (holdsCredential(version) || !(error instanceof VersionConflict)) {
            throw error;
          }
        }
      }
      opts.rotations.set(base.prefix, attempt + 1);
      if (holdsCredential(version)) {
        for (const old of lost) {
          if (old !== null) replaceLostCredential(old, version);
        }
        break;
      }
      if (rotations !== undefined && attempt + 1 >= rotations) break;
      lost.push(version);
    }
  }
  return rotated;
}

/**
 * Reads the value of a `--credential` from its variable, checks it, and
 * holds it under `version`.
 */
async function holdPassedCredential(
  resource: BaseResource,
  target: CredentialTarget,
  version?: string,
): Promise<string> {
  const value = process.env[target.variable];
  if (!value) {
    throw new Error(
      `--credential ${target.id}.${target.name} reads ${target.variable}, which is not set.`,
    );
  }
  recordSecretStrings(value);
  await validateValues(resource, { [target.name]: value }, "deploy");
  return holdCredential(value, version);
}

/**
 * Holds the value of a `--credential` under a new version, and sets the
 * version in the resource's output. The step records the version only.
 */
async function* applyPassedCredential(
  step: DurableStepRunner,
  opts: DeployContext,
  resource: BaseResource,
  target: CredentialTarget,
): AsyncGenerator<any, string, any> {
  const { name } = target;
  const event = { resource, emit: durableEmitter(step, opts.emit) };
  yield* emitLifecycleEvent(event, "rotate", "start", {
    credential: name,
    reason: "passed",
  });
  let version: string;
  try {
    version = yield* step.run("passed", async () =>
      holdPassedCredential(resource, target),
    );
  } catch (error) {
    yield* emitErrorEvent(event, "rotate", error, {
      credential: name,
      reason: "passed",
    });
    throw error;
  }
  if (!holdsCredential(version)) {
    await holdPassedCredential(resource, target, version);
  }
  resource.setOutput({
    ...resource.output,
    [name]: credentialMarker(resource.id, name, version),
  });
  yield* emitLifecycleEvent(event, "rotate", "success", {
    credential: name,
    reason: "passed",
  });
  return version;
}

/**
 * Calls the `rotate` operation of the credential, holds the value it
 * returns, and sets the new version in the resource's output. The step
 * records the version only.
 */
async function* rotateStep(
  step: DurableStepRunner,
  opts: DeployContext,
  resource: BaseResource,
  name: string,
): AsyncGenerator<any, string, any> {
  const event = { resource, emit: durableEmitter(step, opts.emit) };
  yield* emitLifecycleEvent(event, "rotate", "start", { credential: name });
  let version: string;
  try {
    version = yield* step.run("rotate", async () => {
      try {
        const value = await resource.rotate![name]!(
          resource.key,
          getOperationState(resource),
        );
        await validateValues(resource, { [name]: value }, "rotate");
        return holdCredential(value);
      } catch (error) {
        throw scrubCallError(
          error,
          messageScrubber(resource.schema, resource.output),
        );
      }
    });
  } catch (error) {
    yield* emitErrorEvent(event, "rotate", error, { credential: name });
    throw error;
  }
  resource.setOutput({
    ...resource.output,
    [name]: credentialMarker(resource.id, name, version),
  });
  yield* emitLifecycleEvent(event, "rotate", "success", { credential: name });
  return version;
}

/**
 * Writes the credential's version to the record of its resource. The write
 * comes before the resource's operation, which can fail, so the record keeps
 * the edges that it has. A record written before edges were recorded
 * takes the edges in code.
 */
async function* recordCredential(
  session: RecordedSession,
  resource: BaseResource,
  name: string,
  version: string,
): AsyncGenerator<any, RecordedSession, any> {
  const dependsOn = session.node.dependsOn ?? getDependencyIds(resource);
  const output = {
    ...session.node.output,
    [name]: credentialMarker(resource.id, name, version),
  };
  yield* session.persist(
    { ...toPersistedState(session.node, dependsOn), output },
    `credential:${version}`,
  );
  return { ...session, node: { ...session.node, output, dependsOn } };
}
