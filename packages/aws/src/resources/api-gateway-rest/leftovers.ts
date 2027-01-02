import { findEntry } from "src/resources/utils/find-entry";
import { APIGatewayGatewayResponse } from "./api-gateway-gateway-response";
import { APIGatewayIntegration } from "./api-gateway-integration";
import { APIGatewayIntegrationResponse } from "./api-gateway-integration-response";
import { APIGatewayMethodResponse } from "./api-gateway-method-response";
import { APIGatewayResourceMethod } from "./api-gateway-resource-method";
import { apiGatewayClient } from "./client";
import { readLive } from "./shared";

/** What a deployment was made from, by resource ID. */
export type Triggers = Record<string, any>;

/** A part of an API that changes what callers get. */
type Part = {
  id: string;
  /** How an error names it, such as `GET /orders`. */
  label: string;
  /** The part that it belongs to, and goes away with. */
  parent?: string;
};

const METHOD = APIGatewayResourceMethod.type;
const METHOD_RESPONSE = APIGatewayMethodResponse.type;
const INTEGRATION = APIGatewayIntegration.type;
const INTEGRATION_RESPONSE = APIGatewayIntegrationResponse.type;
const GATEWAY_RESPONSE = APIGatewayGatewayResponse.type;

/** The params that tell two parts of a type apart. */
const KEYS: Record<string, readonly string[]> = {
  [METHOD]: ["ResourceId", "HttpMethod"],
  [METHOD_RESPONSE]: ["ResourceId", "HttpMethod", "StatusCode"],
  [INTEGRATION]: ["ResourceId", "HttpMethod"],
  [INTEGRATION_RESPONSE]: ["ResourceId", "HttpMethod", "StatusCode"],
  [GATEWAY_RESPONSE]: ["ResponseType"],
};

const idOf = (type: string, ...key: unknown[]) => JSON.stringify([type, key]);

/**
 * Returns the parts that the API has, but not the code. Deploy deletes what
 * left the code only after it has made the deployment, so these parts are in
 * the new deployment.
 */
export async function findLeftovers(
  restApiId: string,
  triggers: Triggers,
): Promise<string[]> {
  const declared = new Set(
    Object.values(triggers).flatMap((part) => {
      const key = KEYS[part?.type];
      return key
        ? [idOf(part.type, ...key.map((name) => part.config[name]))]
        : [];
    }),
  );
  return (await liveParts(restApiId))
    .filter(
      ({ id, parent }) =>
        !declared.has(id) && (parent === undefined || declared.has(parent)),
    )
    .map(({ label }) => label);
}

/** Throws if the API no longer has a part that the deployment has. */
export async function checkLeftovers(
  restApiId: string,
  deploymentId: string,
  leftovers: readonly string[],
): Promise<void> {
  if (leftovers.length === 0) return;
  const live = new Set((await liveParts(restApiId)).map(({ label }) => label));
  const removed = leftovers.filter((label) => !live.has(label));
  if (removed.length === 0) return;
  throw new Error(
    `The deployment ${deploymentId} still has ${removed.join(", ")}, but the API doesn't. Callers can go on to get what you removed. Change \`version\` of restApiDeployment, and deploy again.`,
  );
}

async function liveParts(restApiId: string): Promise<Part[]> {
  const client = apiGatewayClient();
  const resources = await allPages((position) =>
    client.getResources({ restApiId, position, embed: ["methods"] }),
  );
  const responses = await allPages((position) =>
    client.getGatewayResponses({ restApiId, position }),
  );
  // Take only names from a method, as its integration can have secrets.
  const ofMethods = resources.flatMap(({ id, path, resourceMethods }) =>
    Object.entries(resourceMethods ?? {}).flatMap(([name, method]): Part[] => {
      const label = `${name} ${path}`;
      const parent = idOf(METHOD, id, name);
      const integration = idOf(INTEGRATION, id, name);
      const answers = method?.methodIntegration;
      return [
        { id: parent, label },
        ...Object.keys(method?.methodResponses ?? {}).map((status) => ({
          id: idOf(METHOD_RESPONSE, id, name, status),
          label: `the method response ${status} of ${label}`,
          parent,
        })),
        ...(answers
          ? [{ id: integration, label: `the integration of ${label}`, parent }]
          : []),
        ...Object.keys(answers?.integrationResponses ?? {}).map((status) => ({
          id: idOf(INTEGRATION_RESPONSE, id, name, status),
          label: `the integration response ${status} of ${label}`,
          parent: integration,
        })),
      ];
    }),
  );
  // AWS also lists its own default for each type.
  const ofApi = responses
    .filter(({ defaultResponse }) => !defaultResponse)
    .map(({ responseType }) => ({
      id: idOf(GATEWAY_RESPONSE, responseType),
      label: `the gateway response ${responseType}`,
    }));
  return [...ofMethods, ...ofApi];
}

async function allPages<Item extends object>(
  load: (position?: string) => Promise<{ items?: Item[]; position?: string }>,
): Promise<Item[]> {
  const all: Item[] = [];
  const loadAll = () =>
    findEntry(
      async (position) => {
        const page = await load(position);
        all.push(...(page.items ?? []));
        return { entries: page.items, next: page.position };
      },
      // No entry matches, so this goes through all pages.
      () => [undefined],
      ["*"],
    );
  return readLive("The REST API", () => loadAll().then(() => all));
}
