import { AsyncLocalStorage } from "node:async_hooks";
import type { BaseResource } from "@notation/resource";

type View = { outputs: Map<BaseResource, unknown>; read: Set<string> };

/**
 * Gives each request its own outputs of the resources. The params and the
 * operations of a resource read `output` from the resource itself, and
 * requests that run at the same time set different outputs.
 */
export function outputsPerRequest(resources: BaseResource[]) {
  const views = new AsyncLocalStorage<View>();
  for (const resource of resources) {
    // For code that lost the context of its request, and for a resource whose
    // output the request doesn't set.
    let latest: unknown = resource.output;
    Object.defineProperty(resource, "output", {
      configurable: true,
      enumerable: true,
      get() {
        const view = views.getStore();
        view?.read.add(resource.id);
        return view?.outputs.has(resource)
          ? view.outputs.get(resource)
          : latest;
      },
      set(output: unknown) {
        views.getStore()?.outputs.set(resource, output);
        latest = output;
      },
    });
  }
  return {
    run: <T>(request: () => T): T =>
      views.run({ outputs: new Map(), read: new Set() }, request),
    /** Whether the current request has read the output of the resource. */
    hasRead: (id: string) => views.getStore()?.read.has(id) ?? false,
  };
}
