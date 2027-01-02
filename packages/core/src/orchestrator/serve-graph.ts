import {
  MissingSensitiveValue,
  deployLookup,
  onlyReplaceChanges,
  resolveOutputRefs,
  validateParams,
  type BaseResource,
  type OutputReadListener,
  type RecordedOutputs,
  type ResourceClass,
  type ResourceGroupRef,
} from "@notation/resource";
import {
  assertNoHiddenCredential,
  checkPlannedParams,
} from "@notation/reconciler";
import type { StateNode } from "@notation/state";
import type { Deployment } from "src/config/deployment";
import { customClasses, type CustomClass } from "./custom-classes";
import { getResourceGraph } from "./graph";
import { serveRequests, type Channel } from "./line-protocol";
import { outputsPerRequest } from "./request-outputs";
import { providerSession, type ProviderRequest } from "./serve-providers";
import { serveStateless } from "./serve-stateless";

/** The first line that `serveGraph` writes. */
export type GraphManifest = {
  app: string;
  stage: string;
  /** Null means SQLite. The token always stays with the state client. */
  state: { url: string } | { name: string; url?: string } | null;
  stateless?: boolean;
  resources: {
    id: string;
    type: string;
    provider?: string;
    declaredAt?: string;
    group: ResourceGroupRef | null;
    /** Empty. An engine asks for the params when it knows the outputs. */
    params: {};
    dependsOn: string[];
    fixedDependencies: string[];
    stateTarget: boolean;
    /**
     * The params that are sensitive only in this resource, because they take
     * a sensitive output. An engine hashes them in state.
     */
    protected?: string[];
    /** Only in a session with providers. See `customClasses`. */
    customClass?: CustomClass;
  }[];
};

/**
 * Asks for the params of the resource `id`. `outputs` has the outputs of each
 * deployed resource, by ID. A pending field carries UNKNOWN_AFTER_APPLY.
 * An absent optional output is omitted.
 */
export type ParamsRequest = {
  id: string;
  outputs: Record<string, StateNode["output"]>;
  evaluation?: {
    recordedOutputs?: RecordedOutputs;
    apply: boolean;
    exclude?: string[];
    placeholders?: string[];
    /**
     * Resources that the engine plans at the same time, and that come first.
     * The request fails if the params read the output of one of these, so
     * that the engine asks again when it has that output.
     */
    unfinished?: string[];
  };
};

export type ParamsResponse =
  | { params: unknown; config?: unknown; error?: undefined }
  /** The params take this output, and `outputs` has only the hash of it. */
  | { missing: { resource: string; name: string } }
  | { error: string };

/**
 * Lets an engine that isn't written in TypeScript deploy an app that is. Writes
 * the graph as a line of JSON, and then answers each `ParamsRequest` in `input`
 * with a `ParamsResponse`, also as lines. Only this process can work out
 * params, because `deriveParams` and `map` are functions.
 *
 * Only a write request from deploy can create an archive or bundle.
 */
export async function serveGraph(
  deployment: Deployment,
  channel: Channel,
  applyStateless = false,
  providers?: "plan" | "apply",
): Promise<void> {
  const { manifest, scope, resources, answer } = await graphSession(
    deployment,
    providers,
    channel.write,
  );
  channel.write(`${JSON.stringify(manifest)}\n`);
  if (manifest.stateless) {
    if (applyStateless) {
      await serveStateless(channel, async () => ({ scope, resources }));
    }
    return;
  }
  await serveRequests(channel, answer);
}

export type GraphQuery =
  | ParamsRequest
  | WriteFileRequest
  | CheckRequest
  | { provider: ProviderRequest };

/** A TypeScript entry point or an in-memory declaration from a Blood app. */
export async function graphSession(
  { declare, entryPoint, app, stage, state }: Deployment,
  providers?: "plan" | "apply",
  write?: Channel["write"],
) {
  const scope = { app, stage };
  const { resources } = await getResourceGraph(declare ?? entryPoint, scope, {
    mode: state === false ? "stateless" : "stateful",
  });
  const custom =
    providers && state !== false ? await customClasses(resources) : undefined;
  const manifest: GraphManifest = {
    app,
    stage,
    ...(state === false && { stateless: true }),
    state:
      typeof state !== "object"
        ? null
        : "declare" in state
          ? { name: state.name, url: state.url }
          : { url: state.url },
    resources: resources.map((resource) => ({
      id: resource.id,
      type: resource.type,
      ...(resource.provider !==
        `@notation/${resource.type.split("/")[0]}/resources` && {
        provider: resource.provider,
      }),
      ...(resource.declaredAt && { declaredAt: resource.declaredAt }),
      group: resource.group ?? null,
      params: {},
      stateTarget: resource.isStateRefTarget(),
      ...protectedParams(resource),
      fixedDependencies: resource
        .getFixedDependencies()
        .map(({ id }) => id)
        .sort(),
      dependsOn: resource
        .getDependencies()
        .map(({ id }) => id)
        .sort(),
      ...(custom?.has(resource) && { customClass: custom.get(resource) }),
    })),
  };
  const provider =
    providers && providerSession(resources, scope, providers, write);
  const outputs = outputsPerRequest(resources);
  const respond = async (request: GraphQuery) => {
    if ("provider" in request) {
      if (!provider) {
        throw new Error("Provider operations need a deployment session");
      }
      return provider(request.provider);
    }
    if ("check" in request) {
      const resource = resources.find(({ id }) => id === request.id);
      if (!resource) {
        throw new Error(`The app has no resource ${request.id}`);
      }
      await validateParams(resource, request.check, "deploy", {
        partial: request.partial,
      });
      return {};
    }
    if ("write" in request) {
      const resource = resources.find(({ id }) => id === request.id);
      if (
        !resource ||
        (resource.type !== "std/fs/Zip" &&
          resource.type !== "build/bundle/Bundle")
      ) {
        throw new Error(`No build output for ${request.id}`);
      }
      const params = await resource.getParams();
      return await buildFile(resource.id, params, request.write, () =>
        resource.create(params, {} as never),
      );
    }
    const params = await resolveParams(resources, request).catch((error) => {
      if (!(error instanceof MissingSensitiveValue)) throw error;
      return { missing: { resource: error.resource.id, name: error.output } };
    });
    const early = request.evaluation?.unfinished?.find(outputs.hasRead);
    if (early) {
      throw new Error(`${request.id} reads ${early}, which isn't planned yet`);
    }
    return params;
  };
  const answer = (request: GraphQuery) => outputs.run(() => respond(request));
  return { manifest, scope, resources, answer };
}

function protectedParams(resource: BaseResource) {
  const { schema = {} } = resource.constructor as Partial<
    ResourceClass<any, any, any>
  >;
  resource.protectSensitiveRefs();
  const names = Object.entries(resource.schema).flatMap(([name, item]) =>
    item.sensitive && !schema[name]?.sensitive ? [name] : [],
  );
  return names.length ? { protected: names } : {};
}

type CheckRequest = {
  id: string;
  check: Record<string, unknown>;
  partial: boolean;
};

type WriteFileRequest = { id: string; write: string };

/** Build only the file whose inputs deploy compared and recorded. */
export async function buildFile(
  id: string,
  params: Record<string, unknown>,
  expected: string | undefined,
  write: () => Promise<unknown>,
) {
  if (expected !== undefined) {
    if ((params.sourceSha256 ?? params.FileSha256) !== expected) {
      throw new Error(`${id} changed since the plan. Start a new deploy.`);
    }
    await write();
  }
  return { params };
}

async function resolveParams(
  resources: BaseResource[],
  { id, outputs, evaluation }: ParamsRequest,
) {
  const resource = resources.find((candidate) => candidate.id === id);
  if (!resource) throw new Error(`The app has no resource ${id}`);
  for (const other of resources) {
    const output = Object.hasOwn(outputs, other.id) ? outputs[other.id] : null;
    other.setOutput(output as never);
  }
  const recordedOutputs = evaluation?.recordedOutputs;
  const placeholders = new Set(evaluation?.placeholders);
  const onOutputRead: OutputReadListener = (target, field) => {
    if (!placeholders.has(target.id)) return;
    const item = target.schema[field];
    if (!item || !onlyReplaceChanges(item)) {
      throw new Error(
        `${id} reads ${target.id}.${field}, which can change when its placeholder is updated`,
      );
    }
  };
  if (!evaluation?.apply) {
    assertNoHiddenCredential(resource);
    const params = await resource.planParams({ recordedOutputs, onOutputRead });
    const known = Object.hasOwn(outputs, id) ? outputs[id] : undefined;
    await checkPlannedParams(
      resource,
      params,
      known && { params: known },
      "plan",
    );
    return { params };
  }
  const exclude = new Set(evaluation.exclude);
  const params = await resource.getParams({
    recordedOutputs,
    onOutputRead,
    excludeContributionsFrom: new Set(
      resources.filter((r) => exclude.has(r.id)),
    ),
  });
  // A delete reconstructs the resource with its original config. Params
  // also contain derived fields and contributions from other resources.
  return {
    params,
    config: resolveOutputRefs(resource.config ?? {}, deployLookup),
  };
}
