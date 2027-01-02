# API Gateway

Expose public or JWT-authenticated HTTP endpoints backed by AWS API Gateway v2 HTTP APIs and Lambda proxy integrations.

For API keys, usage plans, request validation and caches, see [REST APIs](./api-gateway-rest.md).

For AWS credential and region setup, see [AWS Overview](./overview.md).

This example uses `valibot`. Install it if your project doesn't have it:

```sh [Terminal]
@pm.add("valibot")
```

Define a shared payload schema, a `$lambda` HTTP handler, and an API Gateway router that wires `POST /orders` to that function:

::code-group

```ts [runtime/create-order.ts]
import { $lambda, apiGateway, DecodeError, type LambdaHandler } from "@notation/aws/lambda";
import { NewOrder } from "../shared/orders";

export const createOrder = $lambda({
  id: "create-order",
  event: () => apiGateway.schema(NewOrder),
});

export const handler: LambdaHandler<typeof createOrder> = async (event) => {
  try {
    const { body: order } = await createOrder.decode(event);
    return { statusCode: 201, body: JSON.stringify({ orderId: order.orderId }) };
  } catch (error) {
    if (!(error instanceof DecodeError)) throw error;
    return { statusCode: 400, body: JSON.stringify({ issues: error.issues }) };
  }
};
```

```ts [infra/api.ts]
import { api, router } from "@notation/aws/api-gateway";
import { createOrder } from "../runtime/create-order";

export const ordersApi = api({ id: "orders-api" });
router(ordersApi).post("/orders", () => createOrder);
```

```ts [shared/orders.ts]
import * as v from "valibot";

export const NewOrder = v.object({
  orderId: v.string(),
  quantity: v.pipe(v.number(), v.integer(), v.minValue(1)),
});
```

::

Each `api()` call provisions an HTTP API (`ProtocolType: "HTTP"`) with an auto-deploying `$default` stage serving from the root URL. Handlers can return either a structured HTTP response (`{ statusCode, headers?, body?, cookies?, isBase64Encoded? }`) or a JSON-serialisable object returned with status `200`.

## Multiple routes

Route multiple HTTP paths on `router(ordersApi)` to one `$lambda` handler and dispatch on `event.routeKey`:

::code-group

```ts [runtime/orders.ts]
import { $lambda, apiGateway, DecodeError, type LambdaHandler } from "@notation/aws/lambda";
import { NewOrder } from "../shared/orders";

export const orders = $lambda({
  id: "orders",
  event: () => apiGateway.schema(NewOrder),
});

export const handler: LambdaHandler<typeof orders> = async (event) => {
  if (event.routeKey === "GET /orders/{id}") {
    return { orderId: event.pathParameters?.id };
  }
  if (event.routeKey === "POST /orders") {
    try {
      const { body } = await orders.decode(event);
      return { statusCode: 201, body: JSON.stringify(body) };
    } catch (error) {
      if (!(error instanceof DecodeError)) throw error;
      return { statusCode: 400, body: JSON.stringify({ issues: error.issues }) };
    }
  }
  return { items: [] };
};
```

```ts [infra/api.ts]
import { api, router } from "@notation/aws/api-gateway";
import { orders } from "../runtime/orders";

const ordersApi = api({ id: "orders-api" });
const ordersRouter = router(ordersApi);

ordersRouter.get("/orders", () => orders);
ordersRouter.get("/orders/{id}", () => orders);
ordersRouter.post("/orders", () => orders);
```

```ts [shared/orders.ts]
import * as v from "valibot";

export const NewOrder = v.object({
  orderId: v.string(),
  quantity: v.pipe(v.number(), v.integer(), v.minValue(1)),
});
```

::

When one `$lambda` serves both bodyless `GET` and JSON `POST` routes, call `decode(event)` only in the `POST` branch. Paths support parameter templates like `"/orders/{id}"` and greedy segments like `"/orders/{proxy+}"` via `event.pathParameters`, leaving path and query parameters as raw string maps.

## Declaration-owned routes

Use `apiGateway.bind(api).defineRoute()` inside `$lambda` when a runtime module owns a single route alongside its handler:

::code-group

```ts [runtime/get-order.ts]
import { $lambda, apiGateway, DecodeError, type LambdaHandler } from "@notation/aws/lambda";
import { ordersApi } from "../infra/api";

export const getOrder = $lambda({
  id: "get-order",
  event: () =>
    apiGateway.bind(ordersApi).defineRoute({
      method: "GET",
      path: "/orders/{id}",
      schema: null,
    }),
});

export const handler: LambdaHandler<typeof getOrder> = async (event) => {
  try {
    await getOrder.decode(event);
    return { orderId: event.pathParameters?.id };
  } catch (error) {
    if (!(error instanceof DecodeError)) throw error;
    return { statusCode: 400, body: error.message };
  }
};
```

```ts [infra/api.ts]
import { api } from "@notation/aws/api-gateway";

export const ordersApi = api({ id: "orders-api" });
```

::

Pass `schema: null` on routes that must reject non-empty request bodies. Self-bound `defineRoute()` targets cannot also be wired through `router()`.

## JWT authorisation

Use `jwtAuthorizer()` to validate bearer tokens in `$request.header.Authorization` at API Gateway before requests reach your Lambda functions:

::code-group

```ts [runtime/customer-orders.ts]
import { $lambda, apiGateway, DecodeError, type LambdaHandler } from "@notation/aws/lambda";
import { OrderClaims } from "../shared/jwt";

export const customerOrders = $lambda({
  id: "customer-orders",
  event: () => apiGateway.schema(null).authSchema(OrderClaims),
});

export const handler: LambdaHandler<typeof customerOrders> = async (event) => {
  try {
    const { claims } = await customerOrders.decode(event);
    return { customerId: claims.sub, expiresAt: claims.exp };
  } catch (error) {
    if (!(error instanceof DecodeError)) throw error;
    return { statusCode: error.part === "claims" ? 403 : 400, body: error.message };
  }
};
```

```ts [infra/api.ts]
import { api, jwtAuthorizer, router } from "@notation/aws/api-gateway";
import { customerOrders } from "../runtime/customer-orders";
import { OrderClaims } from "../shared/jwt";

export const ordersApi = api({ id: "orders-api" });

export const ordersAuth = jwtAuthorizer({
  id: "orders-auth",
  api: ordersApi,
  issuer: "https://auth.example.com/",
  audience: ["https://orders.example.com"],
  scopes: ["orders:read"],
  claims: OrderClaims,
});

router(ordersApi).withAuthorizer(ordersAuth).get("/orders", () => customerOrders);
```

```ts [shared/jwt.ts]
import * as v from "valibot";

// API Gateway passes every JWT claim value as a string.
export const OrderClaims = v.object({
  sub: v.string(),
  exp: v.pipe(v.string(), v.transform(Number)),
  scope: v.string(),
});
```

::

API Gateway HTTP APIs stringify all JWT claim values (including numbers and booleans), so use schema transforms when you need typed non-string claims (see [Types](../../core/types.md)). Branch on `error.part === "claims"` to return `403` for invalid claims and `400` for invalid bodies.

## Endpoint outputs

`api()` returns an `ApiGroup` exposing the underlying `Api` resource at `.api` (there is no `.url` shorthand). Read the deployed base URL via `.api.outputRef("ApiEndpoint")` or compose paths with `text` (see [Resource Wiring](../../core/outputs-and-contributions.md)).

This example uses `@notation/resource`. Install it if your project doesn't have it:

```sh [Terminal]
@pm.add("@notation/resource")
```

```ts [infra/webhooks.ts]
import { api } from "@notation/aws/api-gateway";
import { lambda } from "@notation/aws/lambda";
import { text } from "@notation/resource";

export const ordersApi = api({ id: "orders-api" });

export const webhook = lambda({
  id: "webhook",
  code: { type: "file", path: "external/webhook.mjs" },
});

webhook.fn.contribute({
  Environment: {
    Variables: {
      API_BASE_URL: ordersApi.api.outputRef("ApiEndpoint"),
      ORDERS_URL: text`${ordersApi.api.outputRef("ApiEndpoint")}/orders`,
    },
  },
});
```

You can also inspect `ApiEndpoint` as a clickable link in [notation dashboard](../../cli/dashboard.md).

## CORS

`api({ id })` accepts only `id`, and `.api.contribute()` does not support `CorsConfiguration`. Return `Access-Control-Allow-Origin` headers from your Lambda handlers for simple requests, or declare low-level `apiGateway.Api` and `apiGateway.Stage` resources from `@notation/aws/resources` when API-level `OPTIONS` preflight handling is required:

```ts [infra/cors-api.ts]
import { apiGateway } from "@notation/aws/resources";

export const publicApi = new apiGateway.Api("api:public-api", {
  config: {
    ProtocolType: "HTTP",
    CorsConfiguration: {
      AllowOrigins: ["https://shop.example.com"],
      AllowMethods: ["GET", "POST", "OPTIONS"],
      AllowHeaders: ["content-type", "authorization"],
      AllowCredentials: true,
      MaxAge: 300,
    },
  },
});

export const publicStage = new apiGateway.Stage("api:public-api:stage", {
  config: { StageName: "$default", AutoDeploy: true },
  dependencies: { api: publicApi },
});
```

API Gateway can't remove a single member of a CORS configuration, such as `MaxAge`. When a deploy removes a member, it deletes the API's CORS configuration and then sets the new one, so for a moment the API answers preflight requests without CORS headers.

`AllowCredentials: true` needs the origins listed, or `https://*`. Notation refuses it together with the origin `*`, as API Gateway does.

## Custom domain

These classes put an API on your own domain. Import them from `apiGateway` of `@notation/aws/resources`.

> **These resources are Untested.** They only follow their blueprints, and no test of Notation runs them against AWS. Try them on a stage without production traffic first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) one of them, even with `--override-loss-protection`. You can still destroy them.

| Class | Manages | Status |
| :--- | :--- | :--- |
| `APIGatewayV2DomainName` | A custom domain, with its certificate and TLS settings | **Untested** |
| `APIGatewayV2ApiMapping` | The path of a domain that leads to a stage of an API | **Untested** |

```ts [infra/domain.ts]
import { api } from "@notation/aws/api-gateway";
import { apiGateway } from "@notation/aws/resources";

export const ordersApi = api({ id: "orders-api" });

export const domain = new apiGateway.APIGatewayV2DomainName("orders:domain", {
  config: {
    DomainName: "api.example.com",
    DomainNameConfigurations: [
      {
        CertificateArn:
          "arn:aws:acm:eu-west-1:123456789012:certificate/12345678-1234-1234-1234-123456789012",
        EndpointType: "REGIONAL",
        IpAddressType: "ipv4",
        SecurityPolicy: "TLS_1_2",
      },
    ],
  },
});

export const mapping = new apiGateway.APIGatewayV2ApiMapping("orders:mapping", {
  config: {
    DomainName: domain.outputRef("DomainName"),
    ApiId: ordersApi.api.outputRef("ApiId"),
    Stage: "$default",
    ApiMappingKey: "orders",
  },
});
```

The certificate must be in ACM in the same region and already issued. HTTP and WebSocket APIs need `"REGIONAL"` and `"TLS_1_2"`. **Always set `EndpointType`, `IpAddressType` and `SecurityPolicy`.** AWS returns its own values for the ones you leave out, so every deploy would show a change.

After the first deploy, point the DNS record of the domain at the API Gateway domain name that the AWS console shows. API Gateway allows a change of a domain every 30 seconds in an account.

**A delete of the domain also deletes its API mappings and routing rules**, including those that Notation didn't create. A new domain gets another API Gateway domain name, so the DNS record has to change.

| Parameter of the domain | Description |
| :--- | :--- |
| `DomainName` | Required. Can't change |
| `DomainNameConfigurations` | Required. The endpoint, as above. `OwnershipVerificationCertificateArn` is for mutual TLS with an imported or private certificate |
| `MutualTlsAuthentication` | `TruststoreUri` is an S3 URL of the certificates that clients must have, with an optional `TruststoreVersion`. Deploy turns mutual TLS off when you remove it |
| `RoutingMode` | `"API_MAPPING_ONLY"` by default. `"ROUTING_RULE_ONLY"` and `"ROUTING_RULE_THEN_API_MAPPING"` only work with REST APIs |
| `Tags` | An object. Deploy removes a tag that isn't in your code |

`ApiMappingKey` is the path, and `""` by default for the root of the domain. Deploy can change the API, the stage and the path of a mapping, but not its domain.

## Models and deployments

| Class | Manages | Status |
| :--- | :--- | :--- |
| `APIGatewayV2Model` | A JSON schema that a WebSocket API checks messages with | **Untested** |
| `APIGatewayV2Deployment` | A snapshot of the routes and settings of an API | **Untested** |

```ts [infra/chat.ts]
import { apiGateway } from "@notation/aws/resources";

export const chat = new apiGateway.Api("chat", {
  config: {
    ProtocolType: "WEBSOCKET",
    RouteSelectionExpression: "$request.body.action",
  },
});

export const message = new apiGateway.APIGatewayV2Model("chat:message", {
  config: {
    ApiId: chat.outputRef("ApiId"),
    Name: "message",
    ContentType: "application/json",
    Schema: JSON.stringify({
      type: "object",
      properties: { text: { type: "string" } },
    }),
  },
});
```

A route refers to a model by its name. After you rename a model, the route still has the old name. API Gateway refuses to delete a model that a route uses. HTTP APIs have no models.

A stage without `AutoDeploy` serves the deployment in its `DeploymentId`:

```ts [infra/release.ts]
import { apiGateway } from "@notation/aws/resources";

export const release = new apiGateway.APIGatewayV2Deployment("chat:release-1", {
  config: { ApiId: "a1b2c3d4e5", Description: "Release 1" },
});
```

**A deployment doesn't follow later changes of the API.** To release them, declare another deployment with a new resource ID, and set `DeploymentId` of the stage to its `DeploymentId`. API Gateway refuses a deployment of an API without routes, so the routes must exist first. It also refuses to delete a deployment that a stage uses.

`StageName` moves that stage to the new deployment. Leave it out if Notation also manages the stage, because deploy would then see a change of the stage's `DeploymentId`. It fails for a stage with `AutoDeploy`.

## Developer portal pages

A portal product groups the documentation of your APIs in an API Gateway portal. Notation doesn't manage the portals, so create them outside Notation and add the product there.

| Class | Manages | Status |
| :--- | :--- | :--- |
| `APIGatewayV2PortalProduct` | A product, which holds the pages | **Untested** |
| `APIGatewayV2ProductPage` | A page in Markdown | **Untested** |
| `APIGatewayV2ProductRestEndpointPage` | The page of a method of a REST API | **Untested** |

```ts [infra/portal.ts]
import { apiGateway } from "@notation/aws/resources";

export const shop = new apiGateway.APIGatewayV2PortalProduct("portal:shop", {
  config: { DisplayName: "Shop API", Description: "Orders and deliveries" },
});

export const start = new apiGateway.APIGatewayV2ProductPage("portal:start", {
  config: {
    PortalProductId: shop.outputRef("PortalProductId"),
    DisplayContent: { Title: "Get started", Body: "# Get started" },
  },
});

export const listOrders = new apiGateway.APIGatewayV2ProductRestEndpointPage(
  "portal:list-orders",
  {
    config: {
      PortalProductId: shop.outputRef("PortalProductId"),
      RestEndpointIdentifier: {
        IdentifierParts: {
          RestApiId: "f6g7h8i9j0",
          Stage: "prod",
          Method: "GET",
          Path: "/orders",
        },
      },
      TryItState: "DISABLED",
    },
  },
);
```

**A new page is a draft.** Add it to the product and publish the portal to show it, and publish again after each change. You can change `DisplayContent` of a page and `TryItState` of a method, and no other parameter.

The page of a method shows the documentation in the REST API. Notation can't override its text, because AWS doesn't return the overrides in the form that it takes them. Don't add overrides outside Notation, because AWS doesn't document whether an update of `TryItState` keeps them.

`DisplayName` and `Description` of a product can change. Deploy can't remove a `Description`, so set it to another text instead. Notation doesn't manage the order of the pages or the tags of a product. The output `PortalProductArn` is the ARN that a portal needs.

**Destroying a product deletes all of its pages**, also those that you made outside Notation.

## VPC links

A VPC link lets an HTTP API reach a load balancer or a service in the private subnets of a VPC:

| Class | Manages | Status |
| :--- | :--- | :--- |
| `APIGatewayV2VpcLink` | The connection of API Gateway to a VPC | **Untested** |

```ts [infra/network.ts]
import { apiGateway } from "@notation/aws/resources";

export const vpcLink = new apiGateway.APIGatewayV2VpcLink("vpc-link", {
  config: {
    Name: "shop",
    SubnetIds: ["subnet-0123456789abcdef0", "subnet-0fedcba9876543210"],
    SecurityGroupIds: ["sg-0123456789abcdef0"],
  },
});
```

Use the output `VpcLinkId` as the `ConnectionId` of an integration. Deploy waits until the link is available, and until a deleted one is gone.

**Only `Name` can change.** For other subnets or security groups, declare another link with a new resource ID, move your integrations to it, then remove the old one. Notation doesn't manage the tags of a link.

AWS turns a link off after 60 days without traffic, and its requests fail while AWS turns it on again.

## Permissions of these resources

Domains, mappings, models and deployments need `apigateway:POST`, `apigateway:GET`, `apigateway:PATCH` and `apigateway:DELETE` on their paths, such as `arn:aws:apigateway:eu-west-1::/domainnames/*` and `arn:aws:apigateway:eu-west-1::/apis/*`. The first Regional domain of an account also needs `iam:CreateServiceLinkedRole`.

VPC links need the same four actions on `arn:aws:apigateway:eu-west-1::/vpclinks` and the paths below it.

Portal products and pages need the permissions to create, get, update and delete them, such as `apigateway:CreatePortalProduct`, `apigateway:CreateProductPage` and `apigateway:CreateProductRestEndpointPage`.

## Conflicts and interrupted creates

Notation retries the API Gateway conflict for concurrent modifications. If the conflict persists, let other edits to the API finish. For a duplicate route, check the route key on that API. For a quota or a resource still in use, resolve the reported problem before retrying. For example, API Gateway refuses to delete an API or a stage while a custom domain name has an API mapping to it.

After an interrupted route or authorizer create, Notation looks through the API's routes or authorizers. If the API itself is gone, the child is gone too. If a later page is missing, Notation stops because it cannot tell whether the child exists.

## Reference

### API options

`api(config)` accepts `{ id }` (`NameSafe<Id>`, `1` to `64` characters matching `[A-Za-z0-9_-]`; changing `id` replaces the API) and returns an `ApiGroup` containing an `Api` (`ProtocolType: "HTTP"`) and an auto-deploying `$default` `Stage`. Access the underlying `Api` resource via `.api` (`outputRef("ApiEndpoint")`, `outputRef("ApiId")`, `outputRef("ExecuteApiSourceArn")`).

### Router methods

`router(apiGroup)` exposes `.get(path, target)`, `.post(path, target)`, `.put(path, target)`, `.patch(path, target)`, `.delete(path, target)`, and `.withAuthorizer(authorizer)`:

- **`path`** (`` `/${string}` ``, required) – Route path starting with `/`, supporting parameter templates such as `"/orders/{id}"` and greedy paths such as `"/orders/{proxy+}"`. Notation refuses a path that API Gateway refuses, such as one with a trailing slash, a parameter used twice, or a greedy parameter before the last part.
- **`target`** (`ApiGatewayTarget`, required) – A `() => fn` thunk returning a `$lambda` declaration (with `apiGateway.schema(...)` or no `event`), or a `LambdaGroup` from `lambda()`.

Router validation and integration rules:

- **Shared integrations** – Multiple routes on one API targeting the same Lambda share one `LambdaIntegration` and one `LambdaPermission`; routes across two APIs create one pair per API.
- **Unique routes** – Duplicate `METHOD /path` routes on the same API, non-HTTP `$lambda` triggers, and self-bound `defineRoute()` targets throw.

### Route options

`apiGateway.bind(api).defineRoute(options)` accepts four options:

| Option | Description |
| :--- | :--- |
| `method` | Required HTTP method: `"GET"`, `"POST"`, `"PUT"`, `"PATCH"`, or `"DELETE"` |
| `path` | Required route path starting with `/` |
| `schema` | Required `StandardSchemaV1` body validator, or `null` for bodyless routes |
| `auth` | Optional `JwtAuthorizerGroup` created by `jwtAuthorizer()` on the same `api` |

### JWT authorizer options

`jwtAuthorizer(config)` creates a `JwtAuthorizerGroup`:

| Option | Description |
| :--- | :--- |
| `id` | Required `IdOption<Id>` scoped to the API |
| `name` | Optional AWS authorizer name override; defaults to `id` |
| `api` | Required `ApiGroup` whose routes this authorizer guards |
| `issuer` | Required `https://` URL of the OIDC or JWT issuer, mapped to `JwtConfiguration.Issuer` |
| `audience` | Required `string[]` of `1` to `50` different JWT audiences, mapped to `JwtConfiguration.Audience` |
| `scopes` | Optional `string[]` of up to `10` different OAuth scopes, of which a token must have one; defaults to `[]` |
| `claims` | Optional `StandardSchemaV1` validator used by `decode()` on JWT claims |

`jwtAuthorizer()` sets `IdentitySource` to `["$request.header.Authorization"]` and `AuthorizerType` to `"JWT"`. `id` must be `1` to `64` name-safe characters (changing it replaces the authorizer), and `name` omits the stage prefix.

`JwtAuthorizerGroup` (detectable via `isJwtAuthorizerGroup()`) exposes `.api`, `.auth` (`AuthInstance`), `.claims`, and `.scopes`.

| Rule | Behaviour |
| :--- | :--- |
| Same API required | `withAuthorizer(auth)` and `defineRoute({ auth })` throw if `auth` belongs to another API |
| Unique name per API | Both `id` and `name ?? id` must be unique within an API |
| Auth mode match | Public routes reject `.authSchema(...)` and protected routes reject `apiGateway.schema(body)` |
| Claims schema identity | Authorizer and `.authSchema()` schemas must reference the same validator instance when both are set |
| Unchecked claims | Omitting `claims` or calling `.authSchema()` with no arguments returns raw `JwtClaims` |

### Request decoding

Calling `await fn.decode(event)` runs these steps in order:

1. **JWT claims** – Validates `requestContext.authorizer.jwt.claims` on `apiGateway-jwt` events, throwing `DecodeError` (`part: "claims"`) on failure.
2. **Base64 decoding** – Decodes `event.body` from base64 to UTF-8 when `isBase64Encoded` is `true`.
3. **Null body schema** – Rejects non-empty bodies with `DecodeError` (`part: "body"`) when `schema` is `null`.
4. **Standard Schema body** – Parses JSON bodies (or passes `undefined` when empty) and validates against the schema.
5. **Decoded result** – Returns `{ ...event, body }` (plus `claims` on protected routes), preserving request metadata.

### Payload responses

Lambda integrations use `PayloadFormatVersion: "2.0"`. `LambdaHandler<typeof fn>` types `event` as `APIGatewayProxyEventV2` (or `APIGatewayJWTProxyEventV2<JwtClaims>` for protected routes) and the return type as `ApiGatewayResult`.

### Standalone handler types

When deploying external handlers with `lambda()`, `@notation/aws/lambda` exports:

| Type | Description |
| :--- | :--- |
| `ApiGatewayHandler` | `(event: APIGatewayProxyEventV2, context: Context) => ApiGatewayResult \| Promise<ApiGatewayResult>` |
| `JWTAuthorizedApiGatewayHandler<ClaimsType>` | Handler typed with `APIGatewayJWTProxyEventV2<ClaimsType>` |
| `APIGatewayJWTProxyEventV2<T>` | HTTP v2 event with `requestContext.authorizer.jwt.claims` typed as `T` |
| `JwtClaims` | Raw API Gateway JWT claims map |
