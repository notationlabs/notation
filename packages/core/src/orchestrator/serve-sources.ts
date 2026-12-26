import { randomUUID } from "node:crypto";
import { decideSource, readSource, sourceState } from "@notation/reconciler";
import {
  isCredentialMarker,
  isCredentialSource,
  validateParams,
  validateValues,
  type BaseResource,
  type CredentialMarker,
  type ResourceType,
} from "@notation/resource";
import type { StateNode } from "@notation/state";
import { recordSecretValue } from "@notation/utils";
import { loadProviderRegistry } from "../provisioner/resource-registry";
import { serveRequests, type Channel } from "./line-protocol";

export type SourceRequest =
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
  await serveRequests<SourceRequest>(channel, sourceSession());
}

export function sourceSession(resources?: BaseResource[]) {
  const executionId = randomUUID();
  const loaders = new Map<string, () => Promise<string>>();
  return async (request: SourceRequest) => {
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
      : await packagedSource(type, id, params);
    if (!source || !isCredentialSource(source)) {
      throw new Error(`${id} is not a source`);
    }
    await validateParams(source, params, plan ? "plan" : "deploy");
    const context = { app, stage, id, executionId };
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
      let loaded: string | undefined;
      loaders.set(key, async () => {
        if (loaded !== undefined) return loaded;
        const credential = await source.loadCredential(
          sourceState(source, change.output),
          context,
        );
        if (typeof credential !== "string") {
          throw new Error(`${id} must supply a string credential`);
        }
        recordSecretValue(credential);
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
