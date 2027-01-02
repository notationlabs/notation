// Checking level: untested
import * as v from "valibot";
import { resource } from "@notation/resource";
import type { GetBasePathMappingOutput } from "@notation/blueprints-aws-api-gateway";
import { apiGatewayClient } from "./client";
import type { SchemaOf } from "./schema-of";
import {
  create,
  fieldOperations,
  observe,
  parentId,
  PROVIDER,
  readLive,
  refuseExisting,
  remove,
  sendPatch,
  type Field,
} from "./shared";

const NAME = "APIGatewayBasePathMapping";

/** What API Gateway takes for an empty path, and for no stage. */
const NONE = "(none)";

const items = {
  DomainName: parentId,
  /** The path after the domain. `(none)` stands for the empty path. */
  BasePath: {
    propertyType: "param",
    presence: "required",
    immutable: true,
    primaryKey: true,
    value: v.pipe(
      v.string(),
      v.minLength(1, "Expected a path, or (none) for the empty path"),
    ),
  },
  RestApiId: {
    propertyType: "param",
    presence: "required",
    value: v.string(),
  },
  /**
   * The stage that gets the requests. With `(none)`, callers have the name of
   * the stage in the URL.
   */
  Stage: {
    propertyType: "param",
    presence: "required",
    value: v.pipe(
      v.string(),
      v.minLength(1, "Expected the name of a stage, or (none)"),
    ),
  },
} as const;

const FIELDS: Record<string, Field> = {
  RestApiId: { path: "/restapiId" },
  Stage: { path: "/stage" },
};

/**
 * Untested. Replacement is disabled. Sends the requests for a path of a custom
 * domain to a stage of an API. It is for public domains. Deploy reads the
 * mapping before it creates it, and refuses one that exists.
 *
 * Follows the blueprint `aws/api-gateway/base-path-mapping` at version 1.0.0.
 */
export const APIGatewayBasePathMapping = resource<SchemaOf<typeof items>>({
  type: "aws/apiGatewayRest/APIGatewayBasePathMapping",
  provider: PROVIDER,
  deletes: false,
  requireCreateResult: true,
  untested: true,
})
  .defineSchema(items)
  .defineOperations({
    create: async (params) => {
      const client = apiGatewayClient();
      await refuseExisting(NAME, () =>
        client.getBasePathMapping(request(params)),
      );
      await create(() =>
        client.createBasePathMapping({
          ...request(params),
          restApiId: params.RestApiId,
          stage: params.Stage,
        }),
      );
    },

    read: async (key, _context, params) => ({
      ...key,
      ...observe(params, settingsOf(await readMapping(key))),
    }),

    update: async (key, patch, params) => {
      const live = settingsOf(await readMapping(key));
      await sendPatch(fieldOperations(FIELDS, patch, params, live), (input) =>
        apiGatewayClient().updateBasePathMapping({ ...request(key), ...input }),
      );
    },

    delete: (key) =>
      remove(() => apiGatewayClient().deleteBasePathMapping(request(key))),
  });

export type APIGatewayBasePathMappingInstance = InstanceType<
  typeof APIGatewayBasePathMapping
>;

type Key = { DomainName: string; BasePath: string };

const request = ({ DomainName, BasePath }: Key) => ({
  domainName: DomainName,
  basePath: BasePath,
});

const readMapping = (key: Key) =>
  readLive(NAME, () => apiGatewayClient().getBasePathMapping(request(key)));

const settingsOf = (live: GetBasePathMappingOutput) => ({
  RestApiId: live.restApiId,
  Stage: live.stage || NONE,
});
