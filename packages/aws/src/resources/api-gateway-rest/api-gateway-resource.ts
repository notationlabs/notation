// Checking level: untested
import * as v from "valibot";
import { resource } from "@notation/resource";
import { apiGatewayClient } from "./client";
import type { SchemaOf } from "./schema-of";
import {
  createWithId,
  fieldOperations,
  inApiQueue,
  observe,
  ownId,
  parentId,
  PROVIDER,
  readLive,
  remove,
  sendPatch,
  type Field,
} from "./shared";

const NAME = "APIGatewayResource";

const items = {
  RestApiId: parentId,
  ResourceId: ownId,
  /** The resource above this one. Use `RootResourceId` of the API for `/`. */
  ParentId: { propertyType: "param", presence: "required", value: v.string() },
  /** One segment of the path, such as `orders`, `{id}` or `{proxy+}`. */
  PathPart: {
    propertyType: "param",
    presence: "required",
    value: v.pipe(
      v.string(),
      v.regex(/^[^/]+$/, "Expected one segment of a path, without a slash"),
    ),
  },
  /** The whole path, such as `/orders/{id}`. */
  Path: { propertyType: "computed", presence: "required", value: v.string() },
} as const;

const FIELDS: Record<string, Field> = {
  ParentId: { path: "/parentId" },
  PathPart: { path: "/pathPart" },
};

/**
 * Untested. Replacement is disabled. A path of a REST API, which can have
 * methods and further paths below it. Create always makes another resource, and
 * AWS refuses a path that the API has.
 *
 * Follows the blueprint `aws/api-gateway/resource` at version 1.0.0.
 */
export const APIGatewayResource = resource<SchemaOf<typeof items>>({
  type: "aws/apiGatewayRest/APIGatewayResource",
  provider: PROVIDER,
  deletes: "methods",
  untested: true,
})
  .defineSchema(items)
  .defineOperations({
    create: ({ RestApiId, ParentId, PathPart }) =>
      inApiQueue(RestApiId, async () => ({
        ResourceId: await createWithId(NAME, () =>
          apiGatewayClient().createResource({
            restApiId: RestApiId,
            parentId: ParentId,
            pathPart: PathPart,
          }),
        ),
      })),

    read: async (key, _context, params) => {
      const live = await readPath(key);
      return {
        ...key,
        ...observe(params, {
          ParentId: live.parentId,
          PathPart: live.pathPart,
        }),
        Path: live.path,
      };
    },

    update: (key, patch, params) =>
      inApiQueue(key.RestApiId, async () => {
        const live = await readPath(key);
        const operations = fieldOperations(FIELDS, patch, params, {
          ParentId: live.parentId,
          PathPart: live.pathPart,
        });
        await sendPatch(operations, (input) =>
          apiGatewayClient().updateResource({ ...request(key), ...input }),
        );
      }),

    delete: (key) =>
      inApiQueue(key.RestApiId, () =>
        remove(() => apiGatewayClient().deleteResource(request(key))),
      ),
  });

export type APIGatewayResourceInstance = InstanceType<
  typeof APIGatewayResource
>;

type Key = { RestApiId: string; ResourceId: string };

const request = ({ RestApiId, ResourceId }: Key) => ({
  restApiId: RestApiId,
  resourceId: ResourceId,
});

const readPath = (key: Key) =>
  readLive(NAME, () => apiGatewayClient().getResource(request(key)));
