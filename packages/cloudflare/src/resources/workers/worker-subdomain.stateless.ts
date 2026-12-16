import {
  ResourceCreationUnknownError,
  ResourceOperationPendingError,
  stateless,
  validateParams,
} from "@notation/resource";
import {
  readSubdomain,
  subdomainOutput,
  WorkerSubdomain,
} from "./worker-subdomain";

export const StatelessWorkerSubdomain = stateless(WorkerSubdomain, {
  config: ["PreviewsEnabled"],
  async deploy(resource, context) {
    const params = await resource.getParams();
    await validateParams(resource, params, "deploy");

    const previews = params.PreviewsEnabled ?? true;

    async function read() {
      const route = await readSubdomain(params);

      if (!route) {
        throw new ResourceOperationPendingError(
          `Waiting for ${params.ScriptName} subdomain settings`,
          { retryAfterMs: 1000 },
        );
      }

      return route;
    }

    const live = await context.until(read);

    if (!live.enabled || live.previews_enabled !== previews) {
      const failure = await context.change(
        live.enabled ? "update" : "create",
        async (operation) => {
          try {
            await resource.create(params, operation);
          } catch (error) {
            if (ResourceCreationUnknownError.is(error)) return error;
            throw error;
          }
        },
      );
      await context.until(read, (route) => {
        if (route.enabled && route.previews_enabled === previews) return true;

        if (failure) {
          throw new ResourceOperationPendingError(
            `Could not confirm workers.dev settings: ${failure.message}`,
            {
              retryAfterMs: 1000,
              cause: failure,
            },
          );
        }

        return false;
      });
    }

    const output = await context.until(() => subdomainOutput(params));
    return { ...params, ...output };
  },
});
