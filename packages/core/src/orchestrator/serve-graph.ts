import {
  isCredentialRef,
  type BaseResource,
  type ResourceGroupRef,
} from "@notation/resource";
import type { Deployment } from "src/config/deployment";
import { getResourceGraph } from "./graph";
import { serveRequests, type Channel } from "./line-protocol";

/** The first line that `serveGraph` writes. */
export type GraphManifest = {
  app: string;
  stage: string;
  /** Null means SQLite. The token always stays with the state client. */
  state: { url: string } | null;
  resources: {
    id: string;
    type: string;
    group: ResourceGroupRef | null;
    /** Empty. An engine asks for the params when it knows the outputs. */
    params: {};
    dependsOn: string[];
  }[];
};

/**
 * Asks for the params of the resource `id`. `outputs` has the outputs of each
 * resource that is deployed, by ID, as state records hold them. An output that
 * isn't known yet is left out.
 */
export type ParamsRequest = {
  id: string;
  outputs: Record<string, unknown>;
};

export type ParamsResponse =
  { params: unknown; error?: undefined } | { error: string };

/**
 * Lets an engine that isn't written in TypeScript deploy an app that is. Writes
 * the graph as a line of JSON, and then answers each `ParamsRequest` in `input`
 * with a `ParamsResponse`, also as lines. Only this process can work out
 * params, because `deriveParams` and `map` are functions.
 *
 * Expects a compiled app. It creates the zip files, as they are local, so that
 * an engine can read them.
 */
export async function serveGraph(
  { entryPoint, app, stage, state }: Deployment,
  channel: Channel,
): Promise<void> {
  if (state === false) {
    throw new Error(
      "The deployment graph requires state. This project is stateless.",
    );
  }
  if (typeof state === "object" && !state.url) {
    throw new Error("State store has no URL. Run notation state deploy first.");
  }
  const { resources } = await getResourceGraph(entryPoint, { app, stage });
  for (const resource of resources) {
    assertPortable(resource);
    if (resource.type !== "std/fs/Zip") continue;
    await resource.create(await resource.getParams(), {} as never);
  }
  const manifest: GraphManifest = {
    app,
    stage,
    state: state && state !== "sqlite" && state.url ? { url: state.url } : null,
    resources: resources.map((resource) => ({
      id: resource.id,
      type: resource.type,
      group: resource.group ?? null,
      params: {},
      dependsOn: resource
        .getDependencies()
        .map(({ id }) => id)
        .sort(),
    })),
  };
  channel.write(`${JSON.stringify(manifest)}\n`);
  await serveRequests<ParamsRequest>(channel, async ({ id, outputs }) => ({
    params: await planParams(resources, id, outputs),
  }));
}

async function planParams(
  resources: BaseResource[],
  id: string,
  outputs: ParamsRequest["outputs"],
) {
  const resource = resources.find((candidate) => candidate.id === id);
  if (!resource) throw new Error(`The app has no resource ${id}`);
  for (const other of resources) {
    other.setOutput((outputs[other.id] ?? null) as never);
  }
  return resource.planParams();
}

function assertPortable(resource: BaseResource) {
  if (
    resource.kind === "credential-source" ||
    resource.getOutputRefs().some(isCredentialRef)
  ) {
    throw new Error(
      `${resource.id} uses a credential, which only the TypeScript engine can deploy`,
    );
  }
}
