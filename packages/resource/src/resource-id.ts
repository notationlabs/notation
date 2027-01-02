type Identity = { provider: string; type: string };

// The same rules must work for a record whose provider is no longer installed.
// A construct can already have supplied a product, such as "lambda" for
// the log group of a Lambda. Other class arguments can contain colons too.
type Product = { name: string; prefixes: string[] };
function product(name: string, prefixes = [name]): Product {
  return { name, prefixes };
}

const products = new Map<string, Product>([
  ["aws/sqs/Queue", product("sqs-queue")],
  ["aws/lambda/LambdaFunction", product("lambda")],
  ["aws/lambda/LambdaEventSourceMapping", product("sqs-mapping")],
  ["aws/lambda/LambdaIamRole", product("lambda-role", ["lambda"])],
  ["aws/lambda/LambdaLogGroup", product("lambda-log-group", ["lambda"])],
  ["aws/lambda/LambdaRolePolicy", product("lambda-role-policy", ["lambda"])],
  [
    "aws/lambda/LambdaFunctionConcurrency",
    product("lambda-concurrency", ["lambda"]),
  ],
  [
    "aws/lambda/LambdaPermission",
    product("lambda-permission", [
      "api-permission",
      "eventbridge-permission",
      "eventbridge-pattern-permission",
    ]),
  ],
  ["aws/apiGateway/Api", product("api")],
  ["aws/apiGateway/Stage", product("api-stage", ["api"])],
  ["aws/apiGateway/Route", product("api-route")],
  ["aws/apiGateway/Authorizer", product("api-authorizer")],
  ["aws/apiGateway/LambdaIntegration", product("api-integration")],
  ["aws/eventBridge/EventBus", product("eventbridge-bus")],
  [
    "aws/eventBridge/rule",
    product("eventbridge-rule", [
      "eventbridge-rule",
      "eventbridge-pattern-rule",
    ]),
  ],
  ["cloudflare/workers/WorkerScript", product("worker")],
  [
    "cloudflare/workers/WorkerSubdomain",
    product("worker-subdomain", ["worker"]),
  ],
  ["cloudflare/containers/ContainerApplication", product("container")],
  [
    "cloudflare/containers/ContainerImage",
    product("container-image", ["container"]),
  ],
  ["cloudflare/workflows/Workflow", product("workflow")],
  ["cloudflare/kv/KVJsonValue", product("kv-json")],
  ["std/fs/File", product("file", ["worker", "lambda"])],
  ["std/fs/Zip", product("zip", ["lambda"])],
  ["build/bundle/Bundle", product("bundle")],
  ["1password/secrets/OnePasswordSecret", product("secret", [])],
  ["infisical/secrets/InfisicalSecret", product("secret", [])],
]);

function providerName(provider: string): string {
  const name = provider
    .split("/")
    .slice(0, provider.startsWith("@") ? 2 : 1)
    .join("/");
  switch (name) {
    case "@notation/hetzner":
    case "@notation/digitalocean":
    case "@notation/railway":
    case "@notation/aws":
    case "@notation/cloudflare":
    case "@notation/1password":
    case "@notation/infisical":
    case "@notation/build":
    case "@notation/std":
      return name.slice("@notation/".length);
    default:
      return name;
  }
}

export function productName({ type }: Identity): string {
  return (
    products.get(type)?.name ??
    type
      .slice(type.lastIndexOf("/") + 1)
      .replace(/([A-Z]+)([A-Z][a-z])/g, "$1-$2")
      .replace(/([a-z0-9])([A-Z])/g, "$1-$2")
      .toLowerCase()
  );
}

/** Qualifies a declaration or a pre-upgrade record with the same ID. */
export function resourceIdFor(meta: Identity, id: string): string {
  const provider = providerName(meta.provider);
  const names = products.get(meta.type)?.prefixes;
  if (names?.some((product) => id.startsWith(product + ":"))) {
    return `${provider}:${id}`;
  }
  return `${provider}:${productName(meta)}:${id}`;
}

/** Removes the provider and product, keeping colons in the declaration. */
export function resourceName(id: string): string {
  return id.replace(/^[^:]+:[^:]+:/, "");
}
