import * as v from "valibot";
import { resource, ResourceNotFoundError } from "@notation/resource";
import { matchError } from "@notation/blueprints-core";
import { CloudflareError } from "@notation/blueprints-cloudflare";
import type { GetRouteOutput } from "@notation/blueprints-cloudflare/workers-routing";
import { mapToStandardCreateError, mapToStandardError } from "src/api/errors";
import { workersRouting } from "src/api/workers-routing";

export type WorkersRouteSchema = {
  Key: { ZoneId: string; RouteId: string };
  CreateParams: { ZoneId: string; Pattern: string; Script?: string };
  UpdateParams: { Pattern: string; Script?: string };
  ReadResult: {};
};

const workersRoute = resource<WorkersRouteSchema>({
  type: "cloudflare/workers-routing/WorkersRoute",
  provider: "@notation/cloudflare/resources",
});

const hostOf = (pattern: string) =>
  pattern.replace(/^https?:\/\//, "").split("/")[0]!;

const workersRouteSchema = workersRoute.defineSchema({
  /** The ID of the zone that has the pattern's host name. */
  ZoneId: {
    propertyType: "param",
    presence: "required",
    immutable: true,
    secondaryKey: true,
    value: v.pipe(v.string(), v.minLength(1)),
  },
  RouteId: {
    propertyType: "computed",
    presence: "required",
    primaryKey: true,
    value: v.string(),
  },
  /**
   * The URLs that the route matches, such as `example.com/images/*`. It can
   * start with `http://` or `https://`, and matches both without a scheme.
   * `*` matches any characters, and can only be at the start of the host name
   * and at the end of the pattern. The path is case sensitive.
   */
  Pattern: {
    propertyType: "param",
    presence: "required",
    value: v.pipe(
      v.string(),
      v.regex(
        /^(https?:\/\/)?\*?[^*?/]*(\/[^*?]*)?\*?$/,
        "A route pattern can have `*` only at the start of the host name and at the end of the pattern, and can't have a query string.",
      ),
      // Cloudflare ignores the case of the host name. Two patterns that differ
      // only by it would look like different patterns to `routesWithPattern`.
      v.check(
        (pattern) => !/[A-Z]/.test(hostOf(pattern)),
        "The host name of a route pattern must be lowercase.",
      ),
    ),
  },
  /**
   * The name of the Worker that answers, such as the `scriptName` of a
   * `$worker`. Without it, no Worker answers the URLs, even when a less
   * specific route matches them.
   */
  Script: {
    propertyType: "param",
    presence: "optional",
    value: v.pipe(v.string(), v.minLength(1)),
  },
} as const);

const keyRequest = (key: WorkersRouteSchema["Key"]) => ({
  zone_id: key.ZoneId,
  route_id: key.RouteId,
});

/**
 * Returns an error that names the permission, for a call that Cloudflare
 * refused with a 403. Cloudflare's own message is `Authentication error` or
 * `No access to the specified resource.`, also for a zone that doesn't exist.
 */
function accessError(error: unknown, zoneId: string): Error | undefined {
  if (!(error instanceof CloudflareError) || error.status !== 403) return;
  return new Error(
    `Cloudflare refused access to the Workers routes of the zone ${zoneId}. Check that ZoneId is the ID of your zone, and that CLOUDFLARE_API_TOKEN has the permission Workers Routes: Edit for it.`,
    { cause: error },
  );
}

async function routesWithPattern(zoneId: string, pattern: string) {
  try {
    const routes = await workersRouting.listRoutes({ zone_id: zoneId });
    return routes.filter((route) => route.pattern === pattern);
  } catch (error) {
    throw accessError(error, zoneId) ?? mapToStandardError(error);
  }
}

/** Returns `undefined` when the zone has no route with the ID. */
async function getRoute(
  key: WorkersRouteSchema["Key"],
): Promise<GetRouteOutput | undefined> {
  try {
    return await workersRouting.getRoute(keyRequest(key));
  } catch (error) {
    const known = matchError(error, workersRouting.getRoute);
    if (known?.kind === "not found") return undefined;
    throw (
      accessError(error, key.ZoneId) ?? mapToStandardError(error, { known })
    );
  }
}

/**
 * A URL pattern of a zone whose requests a Worker answers. Create fails when
 * the zone already has a route with the pattern, so deploy never points the
 * traffic of a route that it didn't create at another Worker.
 *
 * The host name also needs a proxied DNS record. Without one, no request
 * reaches the route.
 *
 * Follows the blueprint `cloudflare/workers-routing/route` at version 1.0.0.
 */
export const WorkersRoute = workersRouteSchema.defineOperations({
  // Check the pattern first, so that `find` doesn't take over a route that
  // existed before. If the process stops after deploy records the create and
  // before the check, the next deploy can still take that route over.
  create: async (params) => {
    const [existing] = await routesWithPattern(params.ZoneId, params.Pattern);
    if (existing) {
      throw new Error(
        `The zone ${params.ZoneId} already has a route with the pattern ${params.Pattern}, which ${existing.script ? `runs the Worker ${existing.script}` : "runs no Worker"}. Use another pattern, or delete the existing route (${existing.id}) and deploy again.`,
      );
    }
    try {
      const route = await workersRouting.createRoute({
        zone_id: params.ZoneId,
        pattern: params.Pattern,
        script: params.Script,
      });
      return { RouteId: route.id };
    } catch (error) {
      throw (
        accessError(error, params.ZoneId) ?? mapToStandardCreateError(error)
      );
    }
  },

  find: async (params) => {
    const routes = await routesWithPattern(params.ZoneId, params.Pattern);
    if (routes.length > 1) {
      throw new Error(
        `The zone ${params.ZoneId} has several routes with the pattern ${params.Pattern}: ${routes.map((route) => route.id).join(", ")}`,
      );
    }
    const [route] = routes;
    if (!route) throw new ResourceNotFoundError("No route has the pattern");
    return { RouteId: route.id };
  },

  read: async (key) => {
    const route = await getRoute(key);
    if (!route) throw new ResourceNotFoundError("Workers route was not found");
    return {
      ...key,
      Pattern: route.pattern,
      // The type doesn't say how Cloudflare returns a route without a Worker,
      // so `null` and an empty string count as no Worker too.
      Script: route.script || undefined,
    };
  },

  update: async (key, _patch, params) => {
    let route: GetRouteOutput;
    try {
      route = await workersRouting.replaceRoute({
        ...keyRequest(key),
        pattern: params.Pattern,
        script: params.Script,
      });
    } catch (error) {
      throw accessError(error, key.ZoneId) ?? mapToStandardError(error);
    }
    // The blueprint doesn't know whether a PUT without `script` removes the
    // Worker. If it doesn't, the Worker would go on answering unnoticed.
    if (!params.Script && route.script) {
      throw new Error(
        `Cloudflare left the Worker ${route.script} on the route ${params.Pattern}. To remove it, delete the route in the Cloudflare dashboard, and deploy again.`,
      );
    }
  },

  // The blueprint has no error for deleting a route that is gone, so after a
  // failed delete a read decides whether the route is gone.
  delete: async (key) => {
    try {
      await workersRouting.deleteRoute(keyRequest(key));
    } catch (error) {
      const mapped =
        accessError(error, key.ZoneId) ?? mapToStandardError(error);
      const route = await getRoute(key).catch(() => {
        throw mapped;
      });
      if (route) throw mapped;
    }
  },
});

export type WorkersRouteInstance = InstanceType<typeof WorkersRoute>;
