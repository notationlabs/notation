import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { Blueprint } from "./blueprint.ts";
import { camel, lowerFirst, pascal } from "./code.ts";

/** The Blueprints package of an AWS service, such as `ecr`. */
export function awsBlueprints(service: string): string {
  return `@notation/blueprints-aws-${service}`;
}

// Services whose folder has another name than the service. API Gateway v2 and
// EventBridge had resources before the generator, and saved state has their
// types. API Gateway's REST APIs then needed a name of their own.
const NAMES: Record<string, { folder: string; type: string }> = {
  "aws/api-gateway": { folder: "api-gateway-rest", type: "apiGatewayRest" },
  "aws/apigatewayv2": { folder: "api-gateway", type: "apiGateway" },
  "aws/eventbridge": { folder: "event-bridge", type: "eventBridge" },
};

/** The folder of a service's resources, and the service in their types. */
export function serviceNames(provider: string, service: string) {
  const names = NAMES[`${provider}/${service}`];
  if (names) return names;
  const taken = Object.entries(NAMES).find(
    ([id, { folder }]) => id.startsWith(`${provider}/`) && folder === service,
  );
  if (taken) {
    throw new Error(
      `The folder ${service} already has the resources of ${taken[0]}, so ${provider}/${service} needs another name first.`,
    );
  }
  return { folder: service, type: service };
}

/**
 * The client class of a service in its Blueprints package. "Elastic Load
 * Balancing v2" has the class `ElasticLoadBalancingV2`.
 */
export function awsClientClass(blueprint: Pick<Blueprint, "service">): string {
  return blueprint.service
    .split(/\s+/)
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1))
    .join("");
}

/** The function that returns the client of a service's client class. */
export function awsClientName(className: string): string {
  return `${camel(className)}Client`;
}

/** The last argument of `optionalPackage`, for a folder with another name. */
export function folderArgument(names: {
  folder: string;
  service: string;
}): string {
  return names.folder === names.service
    ? ""
    : `, ${JSON.stringify(names.folder)}`;
}

/** Returns the code of an optional service's `client.ts`. */
export function optionalClient(
  service: string,
  blueprint: Pick<Blueprint, "service">,
): string {
  const className = awsClientClass(blueprint);
  const name = JSON.stringify(service);
  return `import { checked, options } from "src/resources/utils/checked-client";
import { optionalPackage } from "src/resources/utils/optional-package";

const ${className} = (await optionalPackage(${name}, () => import(${JSON.stringify(awsBlueprints(service))})${folderArgument({ folder: serviceNames("aws", service).folder, service })})).${className};

export const ${awsClientName(className)} = checked(${name}, () => new ${className}(options()));
`;
}

/**
 * Whether users install the service's Blueprints package themselves. The
 * `package.json` of `@notation/aws` decides it. The package of an included
 * service is a dependency there, and that of an optional one a peer.
 */
export function isOptionalService(
  packageDir: string,
  provider: string,
  service: string,
): boolean {
  const file = join(packageDir, "package.json");
  if (provider !== "aws" || !existsSync(file)) return false;
  const manifest = JSON.parse(readFileSync(file, "utf8"));
  const name = awsBlueprints(service);
  if (manifest.dependencies?.[name]) return false;
  if (manifest.peerDependencies?.[name]) return true;
  throw new Error(
    `${name} isn't in ${file}. Add the service with: pok aws add ${service}`,
  );
}

/** Returns the code of a service's client module in a provider package. */
export function providerClient(
  provider: string,
  service: string,
  blueprint: Pick<Blueprint, "service">,
): string {
  const className = awsClientClass(blueprint);
  return `import { ${className} } from "@notation/blueprints-${provider}/${service}";

export const ${clientName(service)} = new ${className}();
`;
}

/** The name of a service's client, such as `secretsStore` for `secrets-store`. */
export function clientName(service: string): string {
  return lowerFirst(pascal(service));
}
