# API Gateway REST APIs

AWS API Gateway has two kinds of HTTP endpoints. A REST API has API keys, usage plans, request validation and caches, which an HTTP API lacks. If you don't need these, use an [HTTP API](./api-gateway.md). It takes less code, and Notation tests it.

A REST API is a tree of paths. Each path has methods, and each method has an integration, which says what answers the request. Callers don't see any of this until you copy the API into a deployment, and a stage serves that deployment.

> **These resources are Untested.** They only follow AWS's documentation. Try them on a stage without production traffic first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) one of them, even with `--override-loss-protection`. You can still update and destroy them.

| Class | Manages | Status |
| :--- | :--- | :--- |
| [`APIGatewayRestApi`](#api) | An API and its settings | **Untested** |
| [`APIGatewayResource`](#paths-and-methods) | One segment of a path | **Untested** |
| [`APIGatewayResourceMethod`](#paths-and-methods) | An HTTP method of a path | **Untested** |
| [`APIGatewayIntegration`](#integrations) | What answers a method | **Untested** |
| [`APIGatewayMethodResponse`](#responses) | A status that a method can answer with | **Untested** |
| [`APIGatewayIntegrationResponse`](#responses) | How an answer of the backend becomes that status | **Untested** |
| [`APIGatewayGatewayResponse`](#responses) | The response for an error of API Gateway itself | **Untested** |
| [`APIGatewayDeployment`](#deployments) | A copy of the API that a stage can serve | **Untested** |
| [`APIGatewayStage`](#stages) | A URL of the API | **Untested** |
| [`APIGatewayModel`](#models-and-validators) | A JSON Schema of a payload | **Untested** |
| [`APIGatewayRequestValidator`](#models-and-validators) | What API Gateway checks in a request | **Untested** |
| [`APIGatewayAuthorizer`](#authorizers) | Who can call a method | **Untested** |
| [`APIGatewayApiKey`](#api-keys-and-usage-plans) | A key that callers send | **Untested** |
| [`APIGatewayUsagePlan`](#api-keys-and-usage-plans) | The stages and limits of a set of keys | **Untested** |
| [`APIGatewayUsagePlanKey`](#api-keys-and-usage-plans) | A key in a usage plan | **Untested** |
| [`APIGatewayDomainName`](#custom-domain) | A domain of your own | **Untested** |
| [`APIGatewayBasePathMapping`](#custom-domain) | The API behind a path of the domain | **Untested** |

REST APIs are an [optional service](./overview.md#optional-services), so install their package first:

```sh [Terminal]
@pm.add("@notation/blueprints-aws-api-gateway")
```

Import the classes from the path of the service, `@notation/aws/resources/api-gateway-rest`.

## A whole API

This API sends `GET /orders` to a backend of your own. The backend only answers requests that have a secret header:

```ts [infra/shop-api.ts]
import {
  APIGatewayIntegration,
  APIGatewayResource,
  APIGatewayResourceMethod,
  APIGatewayRestApi,
  APIGatewayStage,
  restApiDeployment,
} from "@notation/aws/resources/api-gateway-rest";
import { sources } from "@notation/std/resources";

const originSecret = new sources.Env("origin-secret", {
  config: { key: "ORIGIN_SECRET", track: "hmac" },
});

export const api = new APIGatewayRestApi("shop-api", {
  config: { RestApiName: "shop" },
});
const RestApiId = api.outputRef("RestApiId");

const orders = new APIGatewayResource("orders", {
  config: {
    RestApiId,
    ParentId: api.outputRef("RootResourceId"),
    PathPart: "orders",
  },
});

const listOrders = new APIGatewayResourceMethod("list-orders", {
  config: {
    RestApiId,
    ResourceId: orders.outputRef("ResourceId"),
    HttpMethod: "GET",
    AuthorizationType: "NONE",
  },
});

const backend = new APIGatewayIntegration("list-orders-backend", {
  config: {
    RestApiId,
    ResourceId: orders.outputRef("ResourceId"),
    HttpMethod: listOrders.outputRef("HttpMethod"),
    Type: "HTTP_PROXY",
    BackendHttpMethod: "GET",
    Uri: "https://backend.example.com/orders",
    SecretRequestHeaders: { "X-Origin-Verify": originSecret.credentials.value },
  },
});

const release = restApiDeployment("release", {
  restApiId: RestApiId,
  of: [orders, listOrders, backend], // [!code highlight]
});

export const prod = new APIGatewayStage("prod", {
  config: {
    RestApiId,
    StageName: "prod",
    DeploymentId: release.outputRef("DeploymentId"),
  },
});
```

Callers then use `https://<RestApiId>.execute-api.<region>.amazonaws.com/prod/orders`.

## API

| Parameter | Description |
| :--- | :--- |
| `RestApiName` | Required. Several APIs can have the same name |
| `Description` | Free text |
| `Version` | A version of your own. Can't change |
| `BinaryMediaTypes` | The media types that pass through as binary data |
| `MinimumCompressionSize` | From how many bytes API Gateway compresses a response. Without it, compression is off |
| `ApiKeySource` | Where the [API key](#api-keys-and-usage-plans) of a request is: `"HEADER"` or `"AUTHORIZER"` |
| `EndpointConfiguration` | `types` has one of `"REGIONAL"`, `"EDGE"` and `"PRIVATE"`, and can't change. `ipAddressType` is `"ipv4"` or `"dualstack"`. `vpcEndpointIds` are the VPC endpoints of a private API |
| `Policy` | The resource policy as JSON text, which decides who can call the API |
| `DisableExecuteApiEndpoint` | Turns off the default URL |
| `SecurityPolicy`, `EndpointAccessMode` | The TLS versions that the API accepts, and how strictly |
| `Tags` | An object. Deploy removes a tag that isn't in your code |

The outputs are `RestApiId` and `RootResourceId`, which is the path `/`.

**Deleting an API deletes its methods, deployments and stages, and its URL never comes back.** Deploy and [`notation destroy`](../../cli/destroy.md) ask you to approve that first.

If each deploy plans the same change of `Policy`, copy the value that the plan shows as the current one. AWS stores some policies in another form, and Notation may not know every one.

## Paths and methods

An `APIGatewayResource` is one segment of a path. `PathPart` is a text such as `orders`, `{id}` for any value, or `{proxy+}` for the rest of the path. `ParentId` is the segment above it.

**Deleting a path deletes its methods.** AWS refuses a path that the API already has.

These are the parameters of a method, next to the required `RestApiId`, `ResourceId` and `HttpMethod`, which can't change:

| Parameter | Description |
| :--- | :--- |
| `AuthorizationType` | Required. `"NONE"`, `"AWS_IAM"`, `"CUSTOM"` or `"COGNITO_USER_POOLS"` |
| `AuthorizerId` | The [authorizer](#authorizers) for the last two types |
| `AuthorizationScopes` | Scopes of which the access token needs at least one |
| `ApiKeyRequired` | Whether a request needs an [API key](#api-keys-and-usage-plans) |
| `RequestParameters` | Whether each parameter is required, such as `{ "method.request.querystring.page": false }` |
| `RequestModels` | The name of the [model](#models-and-validators) for each content type |
| `RequestValidatorId` | The validator, which checks the two above |
| `OperationName` | A name for the documentation of the API |

## Integrations

An integration has the same `RestApiId`, `ResourceId` and `HttpMethod` as its method. Take `HttpMethod` from the output of the method, as above, so that deploy creates the method first.

| Parameter | Description |
| :--- | :--- |
| `Type` | Required. `"HTTP"`, `"HTTP_PROXY"`, `"AWS"`, `"AWS_PROXY"` or `"MOCK"`. Can't change |
| `Uri` | The URL of the backend. For a Lambda function, `arn:aws:apigateway:<region>:lambda:path/2015-03-31/functions/<function ARN>/invocations` |
| `BackendHttpMethod` | The method for the backend. Lambda functions need `"POST"` |
| `Credentials` | The ARN of the role that API Gateway uses for the backend. Can't change |
| `ConnectionType`, `ConnectionId`, `IntegrationTarget` | `"VPC_LINK"`, its ID, and the ARN of a load balancer behind it |
| `RequestParameters` | Where each parameter for the backend comes from, such as `{ "integration.request.path.id": "method.request.path.id" }` |
| `SecretRequestHeaders` | Headers with a secret, by name. Each value is a credential |
| `RequestTemplates`, `PassthroughBehavior`, `ContentHandling` | How API Gateway changes the body |
| `TimeoutInMillis`, `ResponseTransferMode` | How long the backend has, and whether API Gateway streams its answer |
| `CacheNamespace`, `CacheKeyParameters` | Which cached answers a request can get |
| `TlsConfig` | `insecureSkipVerification` accepts any certificate of the backend |

**The state and the plans show `Uri`, `RequestParameters` and `RequestTemplates`, so never put a secret there.** Deploy refuses a [credential](../../core/secrets.md) in them, and a fixed header whose name suggests a secret, such as `Authorization`. It can't recognise every secret, so put each one in `SecretRequestHeaders`.

- **Who else sees a secret header** – API Gateway itself returns it as plain text to anyone who can read the integration.
- **Changes outside Notation** – Deploy sees when a secret header is missing, but not when it has another value. Give the credential a new version to set your value again.
- **Characters** – A secret can't have a single quote, because API Gateway puts the value between single quotes.

## Responses

With the integration types `"HTTP"`, `"AWS"` and `"MOCK"`, you describe each answer yourself. An `APIGatewayMethodResponse` declares a `StatusCode` of the method, with its headers in `ResponseParameters` and its [models](#models-and-validators) in `ResponseModels`. An `APIGatewayIntegrationResponse` with the same `StatusCode` says when to use it, and fills it in:

| Parameter | Description |
| :--- | :--- |
| `SelectionPattern` | A regular expression for the error of a Lambda function, or the status of another backend |
| `ResponseParameters` | The value of each header, such as `{ "method.response.header.Location": "integration.response.header.Location" }` |
| `ResponseTemplates` | The template of the body for each content type |
| `ContentHandling` | `"CONVERT_TO_BINARY"` or `"CONVERT_TO_TEXT"` |

An `APIGatewayGatewayResponse` changes what callers get when API Gateway itself refuses a request. `ResponseType` names the error, such as `"THROTTLED"` or `"DEFAULT_4XX"`, and `StatusCode`, `ResponseParameters` and `ResponseTemplates` describe the response. A header has a name such as `gatewayresponse.header.Access-Control-Allow-Origin`. Deleting the response brings back the default of AWS, but callers get that only after [another deployment](#deployments).

Callers get all of these values, so deploy refuses a credential in them.

## Deployments

**A deployment is a copy, so a later change of the API has no effect on it.** [`restApiDeployment`](#a-whole-api) declares another one each time the API changes. The resource ID of the deployment ends in a hash of the config of each resource in `of`. When you change a method, the next deploy works in this order:

1. It changes the method.
2. It creates a deployment with the new ID, which copies the changed API.
3. It moves the stage to the new deployment.
4. It deletes the old deployment.

`of` takes every resource of the API: paths, methods, integrations, responses, models, validators and authorizers. Deploy fails if it misses one. The settings of the API itself also count.

| Option | Description |
| :--- | :--- |
| `restApiId` | Required. The output of the API, as above |
| `of` | Required. The resources of the API |
| `description` | Free text |
| `version` | Any text. Another one makes a new deployment of the same API |

Some cases need more from you:

- **You remove a method, an integration or a response.** Deploy deletes what left your code last, so the new deployment still has it, and callers can go on to get it. The next deploy fails and names what you removed. Change `version`, and deploy again. Removing a path is the same, because its methods go with it.
- **A secret changes.** The old deployment still sends the old secret of `SecretRequestHeaders`, so the next deploy stops and names the secret. Change `version`. If the secret has a `version` of its own, a new one is enough. A secret without [`track` or `version`](../../core/secrets.md#change-tracking) stops every deploy after the first, because Notation can't know whether it changed.
- **You issue a new value of another resource's credential**, such as with `--credential`. Deploy doesn't notice this, so change `version` yourself.
- **A value changes that isn't in your code**, such as the ID of an authorizer that someone deleted. Deploy refuses to replace the deployment. Change `version`.
- **Someone changes the API outside Notation.** Deploy repairs the API. The deployment keeps its copy, which has the change only if someone also deployed the API.

An `APIGatewayDeployment` of its own has only `RestApiId` and `Description`, and never follows the API. API Gateway refuses to delete a deployment that a stage serves, so deploy moves or deletes the stage first.

## Stages

| Parameter | Description |
| :--- | :--- |
| `RestApiId`, `StageName` | Required. Can't change. The name is a part of the URL |
| `DeploymentId` | Required. The deployment that callers get |
| `Variables` | Values that integrations can use, by name |
| `SecretVariables` | The same for secrets. Each value is a credential |
| `MethodSettings` | Logs, limits and caching for each method, as below |
| `AccessLogSettings` | `destinationArn` and a `format` on one line |
| `CacheClusterEnabled`, `CacheClusterSize` | A cache, which costs money for each hour. Another size starts with an empty cache |
| `CanarySettings` | Sends a `percentTraffic` of the requests to another `deploymentId` |
| `TracingEnabled` | Whether X-Ray traces the requests |
| `ClientCertificateId` | The certificate that API Gateway shows to the backend |
| `Description`, `DocumentationVersion`, `Tags` | Labels. Deploy removes a tag that isn't in your code |

`MethodSettings` has an entry for each method. Its name is `*/*` for all methods, or the path with `~1` for each slash:

```ts [infra/shop-api.ts]
MethodSettings: {
  "*/*": { loggingLevel: "ERROR", metricsEnabled: true },
  "~1orders/GET": { throttlingRateLimit: 100, throttlingBurstLimit: 200 },
},
```

The logs need a role in the settings of API Gateway for your account, which Notation doesn't manage. `dataTraceEnabled` writes whole requests and responses to the log, with any secret in them.

- **Secrets** – The state and the plans show `Variables`. Deploy refuses a credential there, and a name that suggests a secret, such as `dbPassword`. API Gateway returns every variable as plain text to anyone who can read the stage.
- **Removing a variable** – Deploy refuses this, because AWS doesn't document a way. Set another value instead. Deploy leaves variables alone that aren't in your code.
- **Canaries** – When the stage moves to another deployment, deploy removes the canary, moves the stage, and then sets the canary of your code again. In between, every caller gets the same deployment. Deploy stops if your code has no `CanarySettings` but the stage has a canary. Notation doesn't manage the stage variables of a canary, and stops before it would remove them.
- **Web ACL** – The output `WebAclArn` shows the web ACL of the stage. Set it with a resource of AWS WAF.
- **A create that AWS refuses** – AWS takes the log and method settings only after the create. If it refuses them, deploy deletes the new stage, so that you can correct them and deploy again.

**Deleting a stage stops its URL, and deletes its cache and settings.**

## Models and validators

An `APIGatewayModel` has a `ModelName` of letters and digits, a `ContentType`, a `Schema` as JSON Schema draft 4 text, and a `Description`. Methods use it by its name. The name and the content type can't change. A new API can already have the models `Empty` and `Error`, which deploy doesn't take over.

An `APIGatewayRequestValidator` needs `ValidateRequestBody` and `ValidateRequestParameters`, and can have a `RequestValidatorName`. It checks that the required parameters are there, but not their form.

## Authorizers

| Parameter | Description |
| :--- | :--- |
| `RestApiId` | Required. Can't change |
| `AuthorizerName` | Required |
| `Type` | Required. `"TOKEN"` and `"REQUEST"` ask a Lambda function. The others are `"COGNITO_USER_POOLS"` and `"JWT"` |
| `AuthorizerUri` | The Lambda function, in the form of `Uri` of an [integration](#integrations) |
| `AuthorizerCredentials` | The ARN of a role with which API Gateway calls the function |
| `ProviderARNs` | The user pools |
| `JwtConfiguration` | The `issuers` with their `audiences`, and the `defaultAlgorithms`. Can't change |
| `IdentitySource` | Where the identity is, such as `method.request.header.Authorization` |
| `IdentityValidationExpression` | A regular expression that the token must match |
| `AuthorizerResultTtlInSeconds` | How long API Gateway keeps a result, up to `3600`. AWS uses `300` by default |
| `AuthType` | A text of your own for OpenAPI exports |

`Type` can change only between `"TOKEN"` and `"REQUEST"`. For another type, declare a second authorizer, move your methods to it, then remove the first.

## API keys and usage plans

A usage plan says which stages its keys can call, and how often. This gives one partner 1,000 requests a day, and stores the key in a [`SecureString` parameter](./ssm.md#store-a-secret):

```ts [infra/partner.ts]
import {
  APIGatewayApiKey,
  APIGatewayUsagePlan,
  APIGatewayUsagePlanKey,
} from "@notation/aws/resources/api-gateway-rest";
import { SystemsManagerParameter } from "@notation/aws/resources/ssm";

const key = new APIGatewayApiKey("partner", {
  config: { ApiKeyName: "partner", Enabled: true },
});

const plan = new APIGatewayUsagePlan("partners", {
  config: {
    UsagePlanName: "partners",
    ApiStages: [
      { apiId: api.outputRef("RestApiId"), stage: prod.outputRef("StageName") },
    ],
    Quota: { limit: 1000, period: "DAY" },
  },
});

new APIGatewayUsagePlanKey("partner-plan", {
  config: {
    UsagePlanId: plan.outputRef("UsagePlanId"),
    ApiKeyId: key.outputRef("ApiKeyId"),
    KeyType: "API_KEY",
  },
});

new SystemsManagerParameter("partner-key", {
  config: {
    Name: "/shop/prod/partner-key",
    Type: "SecureString",
    Value: key.credentials.KeyValue, // [!code highlight]
  },
});
```

**The value of an API key is a secret.** Another resource takes it from `key.credentials.KeyValue`, and Notation never writes it to the state, a plan or a log. `ApiKeyId` isn't secret. API Gateway makes the value, or you set `Value` to a credential with 20 to 128 letters and digits. The value can't change. For another one, declare a second key, move your callers to it, then remove the first.

The other parameters of a key are `Description`, `CustomerId` for AWS Marketplace, and `Tags`.

| Parameter of a usage plan | Description |
| :--- | :--- |
| `UsagePlanName` | Required |
| `ApiStages` | The stages, each with an optional `throttle` for single methods, such as `{ "/orders/GET": { rateLimit: 5 } }` |
| `Throttle` | `rateLimit` for each second, and `burstLimit` |
| `Quota` | `limit`, `period` as `"DAY"`, `"WEEK"` or `"MONTH"`, and `offset` |
| `Description`, `ProductCode`, `Tags` | Labels, and a product in AWS Marketplace |

- **Limits are a target** – AWS can let more requests through, so don't rely on a quota to control costs or access.
- **Limits of single methods** – Notation sets `throttle` of a stage only when it creates the plan. Deploy refuses a later change of it.
- **Deleting a plan or a key** – Callers with that key lose access. AWS refuses to delete a plan that has stages, so deploy first removes all of them from the plan, also those that someone else added.
- **Waits** – AWS takes one update of a usage plan every 20 seconds for the whole account. Deleting a plan that has stages needs one too.

## Custom domain

`APIGatewayDomainName` gives your APIs a public domain, and `APIGatewayBasePathMapping` says which API answers a path of it:

```ts [infra/domain.ts]
import {
  APIGatewayBasePathMapping,
  APIGatewayDomainName,
} from "@notation/aws/resources/api-gateway-rest";

export const domain = new APIGatewayDomainName("api-domain", {
  config: {
    DomainName: "api.example.com",
    RegionalCertificateArn:
      "arn:aws:acm:eu-west-1:123456789012:certificate/12345678-1234-1234-1234-123456789012",
    EndpointConfiguration: { types: ["REGIONAL"] },
    SecurityPolicy: "TLS_1_2",
  },
});

new APIGatewayBasePathMapping("api-root", {
  config: {
    DomainName: domain.outputRef("DomainName"),
    BasePath: "(none)", // the root of the domain
    RestApiId: api.outputRef("RestApiId"),
    Stage: prod.outputRef("StageName"),
  },
});
```

Then point a DNS record at `RegionalDomainName`, or at `DistributionDomainName` for an `"EDGE"` domain. An alias record in Route 53 also needs `RegionalHostedZoneId` or `DistributionHostedZoneId`.

| Parameter of a domain | Description |
| :--- | :--- |
| `DomainName` | Required, in lower case. Can't change |
| `RegionalCertificateArn` | The ACM certificate of a `"REGIONAL"` domain, in the region of the API |
| `CertificateArn` | The ACM certificate of an `"EDGE"` domain, in `us-east-1` |
| `OwnershipVerificationCertificateArn` | A public certificate that proves that you own the domain, for mutual TLS with an imported or private certificate |
| `EndpointConfiguration` | `types` and `ipAddressType` |
| `SecurityPolicy`, `EndpointAccessMode` | The TLS versions that the domain accepts, and how strictly |
| `MutualTlsAuthentication` | `truststoreUri` is an S3 URL of the certificates that callers must have, with an optional `truststoreVersion`. Deploy turns mutual TLS off when you remove it |
| `RoutingMode` | Whether routing rules or base path mappings choose the API |
| `Tags` | An object. Deploy removes a tag that isn't in your code. It can't change the tags of a domain with `*` |

- **From edge to Regional** – Each type has its own host name, so deploy refuses to swap them at once. First set `types` to both, with both certificates, and deploy. Move your DNS records, then remove the old type and its certificate in another deploy.
- **A domain that waits for you** – If the output `DomainNameStatus` starts with `PENDING_`, AWS needs something from you, such as a proof that you own the domain. Deploy doesn't wait for that.
- **Deleting a domain** – AWS gives a new domain another host name, so your DNS records stop working.
- **Mappings** – `RestApiId` and `Stage` can change, but `DomainName` and `BasePath` can't. With `Stage: "(none)"`, callers put the name of the stage in the URL. Removing a mapping stops the requests for its path.

## Names that are taken

Deploy reads a method, integration, response, model, stage, domain or mapping before it creates it, and refuses one that exists. If someone else creates it at the same moment, deploy can overwrite a method, an integration or a response.

If a deploy stops while AWS creates one of these, the next deploy refuses what it finds. Delete it if it is yours, then deploy again. For an API, a path, a deployment, a validator, an authorizer, a usage plan or a key, AWS chooses the ID. So the next deploy can make a second one, and you delete the first yourself.

## Removing a parameter

AWS documents how to change most parameters, but not how to remove them. Deploy refuses to remove such a parameter, because API Gateway would keep the old value. Set the value that you want instead.

## What Notation leaves out

- **Private custom domains**, with their policies. Private APIs work.
- **Certificates as text**, `CertificateBody` and `CertificatePrivateKey`. Use a certificate of ACM.
- **Stage variables of a canary**, because they can hold a secret and AWS doesn't document how an update takes them.
- **`StageKeys` and `GenerateDistinctId` of an API key**, and **`CloneFrom` of an API**.
- **An API from an OpenAPI file**, documentation parts, client certificates, VPC links and the account settings.

## Permissions

Deploy needs `apigateway:GET`, `apigateway:POST`, `apigateway:PUT`, `apigateway:PATCH` and `apigateway:DELETE` on the paths of the resources, such as `arn:aws:apigateway:eu-west-1::/restapis/*`. The other paths are `/apikeys`, `/usageplans`, `/domainnames` and `/tags`, each with the paths below it.

- **Policies of an API** – `apigateway:UpdateRestApiPolicy`.
- **Roles** – `iam:PassRole` on the role in `Credentials` or `AuthorizerCredentials`.
- **Domains** – `apigateway:AddCertificateToDomain`, `apigateway:RemoveCertificateFromDomain` and `apigateway:UpdateDomainNamePolicy`.
