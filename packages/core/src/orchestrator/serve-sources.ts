import { randomUUID } from "node:crypto";
import {
  decideSource,
  prefetchedFor,
  prefetchSources,
  type PrefetchedValues,
  readSource,
  sourceState,
  recordSecretStrings,
} from "@notation/reconciler";
import {
  isCredentialMarker,
  isCredentialSource,
  validateParams,
  validateValues,
  type BaseResource,
  type CredentialMarker,
  type RecordedOutputs,
  type ResourceType,
} from "@notation/resource";
import type { StateNode } from "@notation/state";
import { scrubSecretValues } from "@notation/utils";
import { loadProviderRegistry } from "../provisioner/resource-registry";
import { serveRequests, type Channel } from "./line-protocol";

export type SourceRequest =
  | {
      op: "prefetch";
      app: string;
      stage: string;
      plan: boolean;
      recordedOutputs: RecordedOutputs;
      sources: {
        id: string;
        type: ResourceType;
        params: Record<string, unknown>;
      }[];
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

/** One child per plan or deploy. A read returns only the revision, computed
 * outputs and credential markers. Only a deploy can redeem its own markers. */
export async function serveSources(channel: Channel) {
  await serveRequests<SourceRequest>(
    channel,
    sourceSession(undefined, channel.write),
  );
}

export function sourceSession(
  resources?: BaseResource[],
  write?: Channel["write"],
) {
  const executionId = randomUUID();
  const loaders = new Map<string, () => Promise<unknown>>();
  const packaged = new Map<string, BaseResource>();
  let prefetched: PrefetchedValues = new Map();
  return async (request: SourceRequest) => {
    if (request.op === "prefetch") {
      if (!resources) {
        for (const { id, type, params } of request.sources) {
          packaged.set(id, await packagedSource(type, id, params));
        }
      }
      prefetched = await prefetchSources({
        resources: resources ?? [...packaged.values()],
        recordedOutputs: request.recordedOutputs,
        point: request.plan ? "plan" : "deploy",
        executionId,
        app: request.app,
        stage: request.stage,
        emit(event) {
          if (event.event === "reconciler.source.notice") {
            // A user may need to unlock a vault before this request can finish.
            const notice = {
              ...event,
              message: scrubSecretValues(event.message),
            };
            write?.(`${JSON.stringify({ notice })}\n`);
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
    const source = resources
      ? resources.find((entry) => entry.id === id && entry.type === type)
      : (packaged.get(id) ?? (await packagedSource(type, id, params)));
    if (!source || source.type !== type || !isCredentialSource(source)) {
      throw new Error(`${id} is not a source`);
    }
    await validateParams(source, params, plan ? "plan" : "deploy");
    const context = {
      app,
      stage,
      id,
      executionId,
      ...(resources || packaged.has(id)
        ? prefetchedFor(prefetched, source)
        : {}),
    };
    const { result, warnings } = await readSource(
      source,
      params,
      context,
      record,
    );
    const change = decideSource(source, record, params, result);
    if (!plan) {
      const { value } = change.output;
      if (!isCredentialMarker(value)) {
        throw new Error(`Missing marker for ${id}`);
      }
      const key = JSON.stringify([id, "value", value.$credential.version]);
      let loaded: unknown;
      loaders.set(key, async () => {
        if (loaded !== undefined) return loaded;
        const credential = await source.loadCredential(
          sourceState(source, change.output),
          context,
        );
        recordSecretStrings(credential);
        await validateValues(source, { value: credential }, "load");
        loaded = credential;
        return credential;
      });
    }
    return { ...change, warnings };
  };
}

async function packagedSource(
  type: ResourceType,
  id: string,
  params: Record<string, unknown>,
) {
  const provider = `@notation/${type.split("/")[0]}/resources`;
  const { registry, failures } = await loadProviderRegistry([provider]);
  const Source = registry.get(type);
  if (!Source) {
    throw new Error(failures[0]?.errorMessage ?? `Unknown source ${type}`);
  }
  return new Source(id, { config: params });
}
