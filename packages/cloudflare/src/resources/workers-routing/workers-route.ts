import * as v from "valibot";
import { resource, ResourceNotFoundError } from "@notation/resource";
import { matchError } from "@notation/blueprints-core";
import { CloudflareError } from "@notation/blueprints-cloudflare";
import type {
  GetRouteOutput,
  ListRoutesOutput,
} from "@notation/blueprints-cloudflare/workers-routing";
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
    // Cloudflare also accepts an uppercase host name, and a pattern without a
    // path. They are refused so that each route has only one way to write its
    // pattern, which `checkPatternIsFree` and the drift check compare.
    value: v.pipe(
      v.string(),
      v.regex(
        /^(https?:\/\/)?(\*|\*?[^*?/:A-Z]+)\/[^*?]*\*?$/,
        "A route pattern needs a lowercase host name and a path, such as example.com/*. It can have `*` only at the start of the host name and at the end of the pattern, and can't have a query string.",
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
    default: "",
    value: v.string(),
  },
} as const);

const keyRequest = (key: WorkersRouteSchema["Key"]) => ({
  zone_id: key.ZoneId,
  route_id: key.RouteId,
});

/**
 * Returns an error that names the permission when Cloudflare refused the call
 * with a 403, and `mapped` otherwise. Cloudflare's own message doesn't name
 * it, and is the same for a zone that doesn't exist.
 */
function explainAccess(mapped: unknown, zoneId: string): unknown {
  if (!(mapped instanceof CloudflareError) || mapped.status !== 403) {
    return mapped;
  }
  return new Error(
    `Cloudflare refused access to the Workers routes of the zone ${zoneId}. Check that ZoneId is the ID of your zone, and that CLOUDFLARE_API_TOKEN has the permission Workers Routes: Edit for it.`,
    { cause: mapped },
  );
}

// Cloudflare ignores the case of the host name, but not of the path.
const lowerHost = (pattern: string) =>
  pattern.replace(/^(https?:\/\/)?[^/]*/i, (start) => start.toLowerCase());

/** Throws when a route other than `ownId` has the pattern. */
async function checkPatternIsFree(
  zoneId: string,
  pattern: string,
  ownId?: string,
): Promise<void> {
  let routes: ListRoutesOutput;
  try {
    routes = await workersRouting.listRoutes({ zone_id: zoneId });
  } catch (error) {
    throw explainAccess(mapToStandardError(error), zoneId);
  }
  const taken = routes.find(
    (route) => route.id !== ownId && lowerHost(route.pattern ?? "") === pattern,
  );
  if (!taken) return;
  throw new Error(
    `The zone ${zoneId} already has a route with the pattern ${pattern}, which ${taken.script ? `runs the Worker ${taken.script}` : "runs no Worker"}. Its ID is ${taken.id}. If you changed the resource ID of this route in your code, change it back. Otherwise, use another pattern, or delete the existing route and deploy again. An earlier deploy that stopped partway may have made it.`,
  );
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
    throw explainAccess(mapToStandardError(error, { known }), key.ZoneId);
  }
}

/**
 * A URL pattern of a zone whose requests a Worker answers. Create and update
 * fail when the zone has another route with the pattern, so deploy never points the
 * traffic of a route that it didn't create at another Worker.
 *
 * The host name also needs a proxied DNS record. Without one, no request
 * reaches the route.
 *
 * Follows the blueprint `cloudflare/workers-routing/route` at version 1.0.0.
 */
export const WorkersRoute = workersRouteSchema.defineOperations({
  // There is no `find`, because deploy calls `find` before every create, and
  // takes over the route that it returns. When the outcome of a create is
  // unknown, the next deploy fails here if Cloudflare made the route.
  create: async (params) => {
    await checkPatternIsFree(params.ZoneId, params.Pattern);
    try {
      const route = await workersRouting.createRoute({
        zone_id: params.ZoneId,
        pattern: params.Pattern,
        script: params.Script || undefined,
      });
      return { RouteId: route.id };
    } catch (error) {
      throw explainAccess(mapToStandardCreateError(error), params.ZoneId);
    }
  },

  read: async (key) => {
    const route = await getRoute(key);
    if (!route) throw new ResourceNotFoundError("Workers route was not found");
    return { ...key, Pattern: route.pattern, Script: route.script ?? "" };
  },

  // The PUT replaces the route, so it sends both params.
  update: async (key, _patch, params) => {
    await checkPatternIsFree(key.ZoneId, params.Pattern, key.RouteId);
    try {
      await workersRouting.replaceRoute({
        ...keyRequest(key),
        pattern: params.Pattern,
        script: params.Script || undefined,
      });
    } catch (error) {
      throw explainAccess(mapToStandardError(error), key.ZoneId);
    }
  },

  // Cloudflare's error for deleting a missing route isn't known, so read the
  // route after a failed delete.
  delete: async (key) => {
    try {
      await workersRouting.deleteRoute(keyRequest(key));
    } catch (error) {
      const gone = await getRoute(key).then(
        (route) => !route,
        () => false,
      );
      if (gone) return;
      throw explainAccess(mapToStandardError(error), key.ZoneId);
    }
  },
});

export type WorkersRouteInstance = InstanceType<typeof WorkersRoute>;
