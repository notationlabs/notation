import { randomUUID } from "node:crypto";
import {
  decideSource,
  prefetchedFor,
  recordHider,
  prefetchSources,
  type PrefetchedValues,
  readSource,
  sourceState,
  recordSecretStrings,
} from "@notation/reconciler";
import {
  isCredentialMarker,
  hideSensitive,
  isCredentialSource,
  revealSensitive,
  validateParams,
  validateValues,
  type BaseResource,
  type CredentialMarker,
  type RecordedOutputs,
  type ResourceType,
} from "@notation/resource";
import type { StateNode } from "@notation/state";
import { writeNotice, type Channel } from "./line-protocol";

export type SourceRequest =
  | {
      op: "prefetch";
      app: string;
      stage: string;
      plan: boolean;
      recordedOutputs: RecordedOutputs;
      ids: string[];
    }
  | {
      op: "read";
      app: string;
      stage: string;
      id: string;
      type: ResourceType;
      params: Record<string, unknown>;
      record?: StateNode;
      plan: boolean;
    }
  | { op: "load"; marker: CredentialMarker };

export function sourceSession(
  resources: BaseResource[],
  write?: Channel["write"],
) {
  const executionId = randomUUID();
  const hideRecord = recordHider({ resources });
  const loaders = new Map<string, () => Promise<unknown>>();
  let prefetched: PrefetchedValues = new Map();
  return async (request: SourceRequest) => {
    if (request.op === "prefetch") {
      prefetched = await prefetchSources({
        resources: resources.filter(({ id }) => request.ids.includes(id)),
        recordedOutputs: request.recordedOutputs,
        point: request.plan ? "plan" : "deploy",
        executionId,
        app: request.app,
        stage: request.stage,
        emit(event) {
          if (event.event === "reconciler.source.notice") {
            writeNotice(write, event);
          }
        },
      });
      return {};
    }
    if (request.op === "load") {
      const { resource, name, version } = request.marker.$credential;
      const load = loaders.get(JSON.stringify([resource, name, version]));
      if (!load) {
        throw new Error(`No current credential for ${resource}.${name}`);
      }
      return { value: await load() };
    }

    const { app, stage, type, id, params, record, plan } = request;
    const source = resources.find(
      (entry) => entry.id === id && entry.type === type,
    );
    if (!source || source.type !== type || !isCredentialSource(source)) {
      throw new Error(`${id} is not a source`);
    }
    await validateParams(source, params, plan ? "plan" : "deploy");
    const context = {
      app,
      stage,
      id,
      executionId,
      ...prefetchedFor(prefetched, source),
    };
    const { result: read, warnings } = await readSource(
      source,
      params,
      context,
      record,
    );
    // Blood sends the values that it has, and a marker for any other. Two
    // markers are equal if their values are.
    const change = decideSource(
      source,
      record && hideRecord(record),
      hideSensitive(source, params),
      read,
    );
    const { value } = change.output;
    if (!isCredentialMarker(value)) {
      throw new Error(`Missing marker for ${id}`);
    }
    const key = JSON.stringify([id, "value", value.$credential.version]);
    // Blood hides the values itself.
    const reply = {
      ...change,
      output: revealSensitive(change.output),
      warnings,
    };
    if (loaders.has(key)) return reply;
    const load = async () => {
      const credential = await source.loadCredential(
        sourceState(source, change.output),
        context,
      );
      recordSecretStrings(credential);
      await validateValues(source, { value: credential }, "load");
      return credential;
    };
    // Operations that run at the same time can need the same credential.
    let loading: Promise<unknown> | undefined;
    loaders.set(key, () => {
      loading ??= load().catch((error) => {
        loading = undefined;
        throw error;
      });
      return loading;
    });
    return reply;
  };
}
