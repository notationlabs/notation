# AWS Lambda

Deploy AWS Lambda functions with colocated event triggers, environment bindings, resource limits, and IAM policies. Notation bundles each runtime module into Node ESM and derives typed handlers and payload decoders from its trigger.

For package setup and AWS credential configuration, see [AWS Overview](./overview.md).

This example uses `valibot` and `@aws-sdk/client-sqs`. Install them if your project doesn't have them:

```sh [Terminal]
@pm.add("valibot @aws-sdk/client-sqs")
```

Pair a shared schema with a `$lambda` runtime module that accepts HTTP orders and pushes them onto an SQS queue, then wire the route in `infra/`:

::code-group

```ts [runtime/create-order.ts]
import { SQSClient, SendMessageCommand } from "@aws-sdk/client-sqs";
import { $lambda, apiGateway, DecodeError, type LambdaHandler } from "@notation/aws/lambda";
import { orderQueue } from "../infra/orders";
import { NewOrder } from "../shared/schema";

const sqsClient = new SQSClient();

export const createOrder = $lambda({
  id: "create-order",
  memory: 256,
  timeout: 10,
  event: () => apiGateway.schema(NewOrder),
  env: () => ({ ORDER_QUEUE_URL: orderQueue.url }),
  policy: () => [orderQueue.grant(["SendMessage"])],
});

export const handler: LambdaHandler<typeof createOrder> = async (event) => {
  try {
    const { body: order } = await createOrder.decode(event);
    const { ORDER_QUEUE_URL } = createOrder.env();
    await sqsClient.send(
      new SendMessageCommand({ QueueUrl: ORDER_QUEUE_URL, MessageBody: JSON.stringify(order) }),
    );
    return { statusCode: 202, body: JSON.stringify({ accepted: true }) };
  } catch (error) {
    if (!(error instanceof DecodeError)) throw error;
    return { statusCode: 400, body: JSON.stringify({ issues: error.issues }) };
  }
};
```

```ts [infra/orders.ts]
import { api, router } from "@notation/aws/api-gateway";
import { queue } from "@notation/aws/sqs";
import { createOrder } from "../runtime/create-order";
import { NewOrder } from "../shared/schema";

export const orderQueue = queue({ id: "orders", schema: NewOrder });

const ordersApi = api({ id: "orders-api" });
router(ordersApi).post("/orders", () => createOrder);
```

```ts [shared/schema.ts]
import * as v from "valibot";

export const NewOrder = v.object({
  orderId: v.string(),
  quantity: v.pipe(v.number(), v.integer(), v.minValue(1)),
});
```

::

Every module calling `$lambda` must export a function named `handler` and use a unique `id`. Notation evaluates `$lambda` at deploy time to provision the function and role, while bundling `handler` with typed `decode()` and `env()` helpers (see [Declarations](../../core/declarations.md)).

## JWT protection

Chain `.authSchema(claims?)` onto `apiGateway.schema(body)` for routes guarded by `jwtAuthorizer()` (or pass `auth` to `apiGateway.bind(api).defineRoute()`):

::code-group

```ts [runtime/profile.ts]
import { $lambda, apiGateway, DecodeError, type LambdaHandler } from "@notation/aws/lambda";
import { JWTClaims } from "../shared/jwt";

export const profile = $lambda({
  id: "profile",
  event: () => apiGateway.schema(null).authSchema(JWTClaims),
});

export const handler: LambdaHandler<typeof profile> = async (event) => {
  try {
    const { claims } = await profile.decode(event);
    return { sub: claims.sub, iss: claims.iss };
  } catch (error) {
    if (!(error instanceof DecodeError)) throw error;
    return { statusCode: error.part === "claims" ? 403 : 400, body: error.message };
  }
};
```

```ts [infra/api.ts]
import { api, jwtAuthorizer, router } from "@notation/aws/api-gateway";
import { profile } from "../runtime/profile";
import { JWTClaims } from "../shared/jwt";

const ordersApi = api({ id: "orders-api" });
const auth = jwtAuthorizer({
  id: "orders-auth",
  api: ordersApi,
  issuer: "https://auth.example.com/",
  audience: ["orders-api"],
  claims: JWTClaims,
});

router(ordersApi).withAuthorizer(auth).get("/profile", () => profile);
```

```ts [shared/jwt.ts]
import * as v from "valibot";

export const JWTClaims = v.object({
  sub: v.string(),
  iss: v.string(),
});
```

::

Pass `null` for bodyless endpoints such as `GET` or `DELETE`, and import any shared claims schema from `shared/` so runtime and infra reference the exact same validator instance. Calling `.authSchema()` with no arguments accepts any `jwtAuthorizer()` and returns raw claims without schema validation (see [API Gateway](./api-gateway.md)).

## SQS consumers

Bind a queue directly inside `$lambda` with `sqs.bind()`, or declare `sqs.schema()` and wire `eventSourceMapping()` from `infra/`:

::code-group

```ts [runtime/orders.ts]
import { $lambda, DecodeError, sqs, type LambdaHandler } from "@notation/aws/lambda";
import { orderQueue } from "../infra/orders";

export const orders = $lambda({
  id: "orders",
  event: () => sqs.bind(orderQueue, { batchSize: 5, reportBatchItemFailures: true }),
});

export const handler: LambdaHandler<typeof orders> = async (event) => {
  const batchItemFailures: { itemIdentifier: string }[] = [];
  for (const record of event.Records) {
    try {
      const { body: order } = await orders.decode(record);
      console.log("processing order", order.orderId);
    } catch (error) {
      if (!(error instanceof DecodeError)) throw error;
      batchItemFailures.push({ itemIdentifier: record.messageId });
    }
  }
  return { batchItemFailures };
};
```

```ts [runtime/refunds.ts]
import { $lambda, sqs, type LambdaHandler } from "@notation/aws/lambda";
import { Refund } from "../shared/schema";

export const refunds = $lambda({
  id: "refunds",
  event: () => sqs.schema(Refund),
});

export const handler: LambdaHandler<typeof refunds> = async (event) => {
  for (const record of event.Records) {
    const { body: refund } = await refunds.decode(record);
    console.log("refund", refund.orderId, refund.reason);
  }
};
```

```ts [infra/orders.ts]
import { eventSourceMapping } from "@notation/aws/lambda";
import { queue } from "@notation/aws/sqs";
import { refunds } from "../runtime/refunds";
import { NewOrder, Refund } from "../shared/schema";

export const orderQueue = queue({ id: "orders", schema: NewOrder });
export const refundQueue = queue({ id: "refunds", schema: Refund });

eventSourceMapping({
  source: refundQueue,
  target: () => refunds,
  batchSize: 10,
});
```

::

Both forms automatically grant `sqs:ReceiveMessage`, `sqs:DeleteMessage`, and `sqs:GetQueueAttributes` on the queue ARN. Self-bound `$lambda` functions cannot also be passed to `eventSourceMapping()` (see [AWS SQS](./sqs.md)).

## EventBridge triggers

Bind EventBridge pattern rules or schedules inside `$lambda` with `eventBridge.bind(bus).defineRule()` or `eventBridge.defineSchedule()`, or wire `eventBridge.schema()` from `infra/` (see [Amazon EventBridge](./event-bridge.md)):

::code-group

```ts [runtime/fulfil-order.ts]
import { $lambda, eventBridge, type LambdaHandler } from "@notation/aws/lambda";
import { ordersBus } from "../infra/orders";
import { NewOrder } from "../shared/schema";

export const fulfilOrder = $lambda({
  id: "fulfil-order",
  event: () =>
    eventBridge.bind(ordersBus).defineRule({
      id: "order-placed",
      pattern: { source: ["shop"], "detail-type": ["OrderPlaced"] },
      schema: NewOrder,
    }),
});

export const handler: LambdaHandler<typeof fulfilOrder> = async (event) => {
  const { detail: order } = await fulfilOrder.decode(event);
  console.log("fulfil", order.orderId);
};
```

```ts [runtime/nightly-digest.ts]
import { $lambda, eventBridge, type LambdaHandler } from "@notation/aws/lambda";
import { rate } from "@notation/aws/event-bridge";

export const nightlyDigest = $lambda({
  id: "nightly-digest",
  event: () =>
    eventBridge.defineSchedule({
      id: "nightly-digest",
      schedule: rate(1, "day"),
    }),
});

export const handler: LambdaHandler<typeof nightlyDigest> = async (event) => {
  console.log("digest at", event.time);
};
```

::

On scheduled functions (`schema: null`) or functions without an `event`, `decode()` is disabled at compile time and throws at runtime.

## Environment variables

Return an object literal with static keys (no spreads or computed keys) from `env: () => ({ ... })`, then call `fn.env()` inside your handler to read cached strings from `process.env`. `fn.env()` throws if any bound variable is missing or if called outside the runtime build.

When unit testing handlers that call `fn.env()`, pass `--conditions=notation-runtime` to your test runner. Notation also rejects deployments whose serialised environment variables exceed AWS Lambda's `4,096`-byte limit.

**Plans and the state show the names of the variables, but not their values.** The [state](../../core/state.md#secret-values) has a salted hash of each value, so deploy notices a changed one, in your code or in Lambda. Everyone who can read the function's configuration in AWS can read the values.

Use a [credential](../../core/secrets.md) for a password or a token, because a short value can be guessed from its hash. State then records the source and version. Changing a different variable preserves the current secret in Lambda. Drift detection can see that a key disappeared. It cannot tell that someone replaced the value under the same key. To restore that value, change the credential version and deploy again.

## IAM policies

Every Lambda receives an execution role with the `lambda.amazonaws.com` assume-role trust policy and an inline policy that grants permission to write to the function's log group. The policy doesn't grant `logs:CreateLogGroup`: when a role granted it, the log group was sometimes created again a few seconds after destroy deleted it. Add least-privilege permissions in `policy: () => [...]` using `.grant()` helpers or explicit policy statements with `text` for dynamic ARNs.

This example uses `@notation/resource`. Install it if your project doesn't have it:

```sh [Terminal]
@pm.add("@notation/resource")
```

```ts [runtime/publish-order.ts]
import { $lambda, apiGateway } from "@notation/aws/lambda";
import { text } from "@notation/resource";
import { ordersBus } from "../infra/orders";
import { NewOrder } from "../shared/schema";

export const publishOrder = $lambda({
  id: "publish-order",
  event: () => apiGateway.schema(NewOrder),
  env: () => ({ ORDERS_BUS_NAME: ordersBus.name }),
  policy: () => [
    ordersBus.grant(["PutEvents"]),
    {
      Effect: "Allow",
      Action: ["ssm:GetParameter"],
      Resource: text`arn:aws:ssm:*:*:parameter/${ordersBus.name}/*`,
    },
  ],
});
```

IAM refuses some statements in a role's inline policy. Notation refuses these itself, without sending the policy to IAM:

- A statement with a `Principal`. The policy always applies to the role that it belongs to.
- A `Sid` with a character other than a letter or digit.
- A character above `U+00FF`, such as `€`.
- A policy of more than `10,240` characters, not counting white space.

Notation checks the policy before the deploy changes anything. When a statement uses an output that isn't known yet, such as the ARN of a new queue, Notation checks the characters of that statement and the length of the policy later, just before the deploy creates the policy.

## External code

Use `lambda()` in `infra/` for external files, `.zip` archives, non-Node runtimes, or custom [bundles](../../authoring/bundles.md), then configure environment variables and permissions via [contributions](../../core/outputs-and-contributions.md).

This example uses `@notation/build`. Install it if your project doesn't have it:

```sh [Terminal]
@pm.add("@notation/build")
```

```ts [infra/external.ts]
import { lambda } from "@notation/aws/lambda";
import { bundle } from "@notation/build/resources";
import { orderQueue } from "./orders";

export const pythonWorker = lambda({
  id: "python-worker",
  runtime: "python3.12",
  code: { type: "file", path: "external/worker.py" },
});

const webhookBundle = bundle({
  id: "webhook-bundle",
  platform: "node",
  entry: "external/webhook.ts",
});

export const webhook = lambda({ id: "webhook", code: webhookBundle, memory: 256, timeout: 15 });

webhook.fn.contribute({ Environment: { Variables: { ORDER_QUEUE_URL: orderQueue.url } } });
webhook.policy.contribute({ PolicyDocument: { Statement: [orderQueue.grant(["SendMessage"])] } });
```

For external TypeScript handlers bundled with `bundle()`, `@notation/aws/lambda` exports standalone handler types backed by `@types/aws-lambda`:

```ts [external/webhook.ts]
import type { ApiGatewayHandler } from "@notation/aws/lambda";

export const handler: ApiGatewayHandler = async (event) => {
  return {
    statusCode: 200,
    body: JSON.stringify({ path: event.rawPath }),
  };
};
```

Pass `LambdaGroup` values returned by `lambda()` directly to trigger builders (`router()`, `eventSourceMapping()`, `rule()`, `schedule()`) without wrapping them in a thunk.

## Versions, layers and other resources

Import these low-level classes from `lambda` in `@notation/aws/resources`.

> **The resources marked Untested only follow AWS's documentation.** Try them on a stage without production traffic first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) one of them, even with `--override-loss-protection`. You can still destroy them.

| Class | Manages | Status |
| :--- | :--- | :--- |
| [`LambdaVersion`](#version) | A published copy of a function | Tested |
| [`LambdaLayerVersion`](#layer-version) | An archive of files that functions share | Tested |
| [`LambdaAlias`](#alias) | A name for a version of a function | Tested |
| [`LambdaFunctionUrl`](#function-url) | An HTTPS endpoint of an alias | Tested |
| [`LambdaCodeSigningConfig`](#code-signing-configuration) | Which signatures a function's code must have | Tested |
| [`LambdaCapacityProvider`](#capacity-provider) | The EC2 capacity of Lambda Managed Instances | **Untested** |
| [`LambdaFunctionEventInvokeConfig`](#asynchronous-calls) | Retries and destinations of asynchronous calls | Tested |
| [`LambdaProvisionedConcurrencyConfig`](#provisioned-concurrency) | Instances that Lambda keeps ready | **Untested** |
| [`LambdaResourcePolicy`](#resource-policy) | The whole policy that says who else can use a function | Tested |
| [`LambdaLayerVersionPermission`](#layer-version-permission) | Another account's access to a layer version | Tested |

The tests on AWS create, update, repair and delete the resources marked Tested. A change of a version, a layer version or a layer version permission makes a new one or is refused, so the tests don't update those. They never call a function, so they don't cover what Lambda does with a call. The sections below name what else they leave out.

Names are fixed. Deploy never takes over a resource that it didn't create.

Deploy refuses to replace an alias, a function URL, an asynchronous configuration, a resource policy or a layer version permission, because that would cut off callers, lose events or take access away. To move one of them, for example to another function:

1. Declare a second one with a new ID, and deploy.
2. Move what uses the first one.
3. Remove the first one from your code, and deploy again.

Deploy also refuses to replace a function that has a version or an alias.

### Version

A version is a copy of a function's code and configuration that never changes:

```ts [infra/release.ts]
import { lambda } from "@notation/aws/lambda";
import { lambda as resources } from "@notation/aws/resources";

const shop = lambda({ id: "shop", code: { type: "file", path: "dist/shop.js" } });

export const v1 = new resources.LambdaVersion("shop:v1", {
  config: {
    FunctionName: shop.fn.outputRef("FunctionName"),
    Description: "First release",
  },
});
```

Deploy publishes the version once, after it has updated the function. **Later changes of the function don't change the version or publish another one.** To publish the next release, change the function and add a `LambdaVersion` with a new ID, such as `shop:v2`.

Deploy fails if Lambda already has a version of the same code and configuration, because Lambda would return that version instead of a new one. If a deploy was interrupted while it published, delete the version that it left before you deploy again.

Deploy refuses a change of `FunctionName` or `Description`, because it would delete the published copy. To delete a version, remove it from your code. Deploy and [`notation destroy`](../../cli/destroy.md) ask you to approve the loss. Lambda refuses to delete a version that an alias uses.

**A version keeps the environment variables that the function had**, including secrets. After you rotate a secret, publish a new version and delete the old ones.

| Parameter | Description |
| :--- | :--- |
| `FunctionName` | Required. The name of the function, not its ARN |
| `Description` | Up to 256 characters. Defaults to the function's description |

The outputs are `Version`, `FunctionArn`, which ends with the version, and `CodeSha256`. Notation doesn't manage the version's runtime updates. To keep instances of it ready, add [provisioned concurrency](#provisioned-concurrency).

Deploy needs the permissions `PublishVersion`, `GetFunctionConfiguration`, `ListVersionsByFunction` and `DeleteFunction` of `lambda`.

### Layer version

A layer is an archive of files that Lambda adds to a function under `/opt`. This one contains fonts:

```ts [infra/invoices.ts]
import { lambda } from "@notation/aws/resources";
import { fs } from "@notation/std/resources";

const fonts = new lambda.LambdaLayerVersion("fonts", {
  config: { LayerName: "shop-fonts", Description: "Fonts for invoices" },
  dependencies: {
    zipFile: new fs.File("fonts:archive", { config: { filePath: "dist/fonts.zip" } }),
  },
});

export const invoices = new lambda.LambdaFunction("invoices", {
  config: {
    Runtime: "nodejs22.x",
    Handler: "invoices.handler",
    Layers: [fonts.outputRef("LayerVersionArn")],
  },
  dependencies: {
    role: new lambda.LambdaIamRole("invoices:role"),
    zipFile: new fs.File("invoices:archive", { config: { filePath: "dist/invoices.zip" } }),
  },
});
```

`lambda()` and `$lambda()` have no option for layers, so the function here is a low-level `LambdaFunction`.

Lambda can't change a version of a layer. So when the archive or a parameter changes, deploy publishes a new version, moves the functions that use its output, and then deletes the old version.

**Functions that this deployment doesn't manage stay on the deleted version.** They keep running, but Lambda refuses any later request that names that version. Give them the new ARN.

To publish an archive from S3, leave out `zipFile` and set `Content`. **Set `S3ObjectVersion` too**, because deploy can't see that the object has changed without it.

| Parameter | Description |
| :--- | :--- |
| `LayerName` | Required. The name of the layer, not its ARN. 1 to 140 letters, digits, `-` and `_` |
| `Content` | The `S3Bucket`, `S3Key` and `S3ObjectVersion` of an archive. With `S3ObjectStorageMode: "REFERENCE"`, Lambda reads the object from your bucket instead of a copy, and the bucket's policy must allow it |
| `Description` | Up to 256 characters |
| `CompatibleRuntimes`, `CompatibleArchitectures` | Labels to filter lists by. Functions with another runtime can still use the layer |
| `LicenseInfo` | An SPDX identifier, a URL or the text of the license, up to 512 characters |

The outputs are `Version`, `LayerArn` and `LayerVersionArn`. To let another account use the layer, add a [layer version permission](#layer-version-permission).

If a deploy was interrupted while it published, check the layer for a version that nothing uses. The next deploy publishes another one.

Deploy needs the permissions `PublishLayerVersion`, `GetLayerVersion` and `DeleteLayerVersion` of `lambda`. An archive in S3 also needs `s3:GetObject`, and `s3:GetObjectVersion` with `S3ObjectVersion`.

### Alias

```ts [infra/release.ts]
export const live = new resources.LambdaAlias("shop:live", {
  config: {
    FunctionName: shop.fn.outputRef("FunctionName"),
    Name: "live",
    FunctionVersion: v1.outputRef("Version"),
  },
});
```

`FunctionVersion` is the number of a published [version](#version), or `"$LATEST"`.

To send part of the traffic to a second version, set `RoutingConfig: { AdditionalVersionWeights: { "2": 0.1 } }`. Both versions must be published. The key `"2"` is the number of a version, so publish that version in an earlier deploy. To stop, remove `RoutingConfig`. Don't set it to an empty object, because every deploy would then update the alias.

**Deleting an alias also deletes its permission statements and its function URL.** An event source mapping of the alias stays enabled and keeps retrying. So deploy refuses a change of `FunctionName` or `Name`, which would delete the alias and cut off its callers.

The tests shift part of the traffic to a second version, and then all of it. They don't check which version answers.

Deploy needs the permissions `CreateAlias`, `GetAlias`, `UpdateAlias` and `DeleteAlias` of `lambda`.

### Function URL

```ts [infra/release.ts]
export const url = new resources.LambdaFunctionUrl("shop:url", {
  config: {
    FunctionName: live.outputRef("FunctionName"),
    Qualifier: live.outputRef("Name"),
    AuthType: "AWS_IAM",
    Cors: {
      AllowOrigins: ["https://shop.example.com"],
      AllowMethods: ["GET", "POST"],
      AllowHeaders: ["content-type"],
    },
  },
});
```

- **`Qualifier` is required**, so this resource can only make the URL of an alias, not of the function itself.
- **The URL has no permissions of its own.** With `AuthType: "NONE"`, it answers 403 until the alias has statements that allow `lambda:InvokeFunctionUrl` and `lambda:InvokeFunction` to everyone. Add them outside Notation. With `"AWS_IAM"`, callers in the same account need both permissions in their own policy.
- **Write `AllowHeaders` in lower case**, as Lambda returns them. `Cors` needs `AllowOrigins`. Remove `Cors` instead of setting an empty object.
- **Deleting the URL loses its address.** A new URL has another address, so deploy refuses a change of `FunctionName` or `Qualifier`. Permission statements stay until you remove them.

The tests use `"AWS_IAM"` and check that Lambda refuses a request without a signature. They don't cover `"NONE"`, signed requests or the CORS headers of a response.

Read the address in the AWS console, because the resource has no output for it. Deploy needs the permissions `CreateFunctionUrlConfig`, `GetFunctionUrlConfig`, `UpdateFunctionUrlConfig` and `DeleteFunctionUrlConfig` of `lambda`.

### Code signing configuration

```ts [infra/signing.ts]
import { lambda } from "@notation/aws/resources";

export const signing = new lambda.LambdaCodeSigningConfig("signing", {
  config: {
    Description: "Shop releases",
    AllowedPublishers: {
      SigningProfileVersionArns: [
        "arn:aws:signer:eu-north-1:123456789012:/signing-profiles/shop/abcdefghij",
      ],
    },
    CodeSigningPolicies: { UntrustedArtifactOnDeployment: "Enforce" },
  },
});
```

`"Warn"` allows a deployment that fails the check, and `"Enforce"` blocks it. All fields are required, because AWS doesn't document how an update clears them. Always set `UntrustedArtifactOnDeployment`. If you leave it out, Lambda returns `"Warn"`, and every deploy updates the configuration.

The resource doesn't manage tags, and doesn't attach the configuration to a function. Lambda refuses to delete or replace a configuration that a function uses. Its error says that another operation is in progress, but you have to remove the configuration from the function first.

**Lambda doesn't check that the signing profiles exist**, so check their ARNs. The tests use ARNs of profiles that don't exist. They don't cover the check of a signature, or a configuration that a function uses.

If a create was interrupted, look for the configuration in AWS before you deploy again. It has no unique name, so deploy can't find it.

Deploy needs the permissions `CreateCodeSigningConfig`, `GetCodeSigningConfig`, `UpdateCodeSigningConfig` and `DeleteCodeSigningConfig` of `lambda`.

### Capacity provider

Functions that use a capacity provider run on EC2 instances in your VPC, which AWS bills to your account.

```ts [infra/capacity.ts]
import { lambda } from "@notation/aws/resources";

export const capacity = new lambda.LambdaCapacityProvider("capacity", {
  config: {
    CapacityProviderName: "shop",
    VpcConfig: {
      SubnetIds: ["subnet-0123456789abcdef0"],
      SecurityGroupIds: ["sg-0123456789abcdef0"],
    },
    PermissionsConfig: {
      CapacityProviderOperatorRoleArn: "arn:aws:iam::123456789012:role/shop-capacity",
    },
    CapacityProviderScalingConfig: { MaxVCpuCount: 16, ScalingMode: "Auto" },
    PropagateTags: { Mode: "None" },
    TelemetryConfig: {
      LoggingConfig: { SystemLogLevel: "INFO", LogGroup: "/aws/lambda/shop-capacity" },
    },
  },
});
```

- **You can change `CapacityProviderScalingConfig`, `PropagateTags` and `TelemetryConfig`.** They are required, because AWS doesn't document how an update clears them. Set each member that you rely on. If AWS returns a default for a member that you left out, every deploy updates the provider.
- **The other fields are fixed**, and deploy can't see whether they differ from your code.
- `CapacityProviderName` is the name, not the ARN. The resource doesn't manage the provider's own tags.
- Delete the function versions that use the provider first. Deploy waits until the provider is gone.

Deploy needs the permissions `CreateCapacityProvider`, `GetCapacityProvider`, `UpdateCapacityProvider` and `DeleteCapacityProvider` of `lambda`, and `iam:PassRole` for the role.

### Asynchronous calls

Services such as S3 and SNS call a function asynchronously: Lambda puts the event in a queue and tries again after an error. This sends the events that failed to an SQS queue:

```ts [infra/release.ts]
export const async = new resources.LambdaFunctionEventInvokeConfig("shop:async", {
  config: {
    FunctionName: live.outputRef("FunctionName"),
    Qualifier: live.outputRef("Name"),
    MaximumRetryAttempts: 1,
    DestinationConfig: {
      OnFailure: { Destination: "arn:aws:sqs:eu-north-1:123456789012:shop-failed" },
    },
  },
});
```

| Parameter | Description |
| :--- | :--- |
| `FunctionName` | Required and fixed. The name of the function, not its ARN |
| `Qualifier` | Required and fixed. The name of an alias or the number of a version. Use `"$LATEST"` for calls that name neither |
| `MaximumRetryAttempts` | How often Lambda tries again after an error, from 0 to 2. Defaults to 2 |
| `MaximumEventAgeInSeconds` | How long Lambda keeps an event, from 60 to 21,600. Defaults to 21,600, which is 6 hours |
| `DestinationConfig` | `OnSuccess` and `OnFailure`, each with the ARN of a standard SQS queue, a standard SNS topic, a function or an event bus as `Destination`. `OnFailure` also takes an S3 bucket |

- **Lambda loses an event that fails for good if `OnFailure` has no destination** and the function has no dead-letter queue.
- The function's role needs permission for the destination, such as `sqs:SendMessage`.
- Deploy fails if a configuration exists. **Don't let another tool write one during a deploy**, because Lambda can't refuse the second write.
- If you remove a setting from your code, deploy removes it in Lambda too. It keeps a `DestinationConfig` that someone else set while your code has none, but the plan doesn't show it. Destroy brings back the defaults.
- Deploy refuses a change of `FunctionName` or `Qualifier`. It would bring back the defaults for the calls that the configuration covers now, and lose the events that fail.
- Lambda can keep the configuration for a while after someone deletes its alias or function outside Notation. A new alias or function with the same name then has it too.
- If a deploy is interrupted during the create, the next one refuses the configuration that it finds. Delete it if it is yours, then deploy again.

The tests use an alias, and an SQS queue as the destination. Other destinations, and whether an event arrives, are untested.

Deploy needs the permissions `PutFunctionEventInvokeConfig`, `GetFunctionEventInvokeConfig` and `DeleteFunctionEventInvokeConfig` of `lambda`.

### Provisioned concurrency

Lambda keeps this number of instances started, so that calls don't wait for a cold start:

```ts [infra/release.ts]
export const ready = new resources.LambdaProvisionedConcurrencyConfig("shop:ready", {
  config: {
    FunctionName: live.outputRef("FunctionName"),
    Qualifier: live.outputRef("Name"),
    ProvisionedConcurrentExecutions: 5,
  },
});
```

**AWS bills the instances all the time, even without calls**, until you remove the resource.

| Parameter | Description |
| :--- | :--- |
| `FunctionName` | Required and fixed. The name of the function, not its ARN |
| `Qualifier` | Required and fixed. The name of an alias or the number of a published version, but not `$LATEST`. Use an alias, so that you can release a new version |
| `ProvisionedConcurrentExecutions` | Required. At least 1. Deploy can change it |

- The total for a function can't be more than its reserved concurrency. Without a reservation, the account must keep 100 unreserved.
- A version with SnapStart can't have provisioned concurrency.
- Deploy waits until the instances are ready. **If Lambda can't start them all, deploy fails with its reason, and the configuration stays.** AWS can bill the instances that did start. The next deploy asks for the whole number again.
- Deploy fails if a configuration exists. Don't let another tool write one during a deploy.
- If a deploy is interrupted before Lambda answers the create, the next one refuses the configuration that it finds. Delete it if it is yours, because it costs money.

Deploy needs the permissions `PutProvisionedConcurrencyConfig`, `GetProvisionedConcurrencyConfig` and `DeleteProvisionedConcurrencyConfig` of `lambda`.

### Resource policy

This policy lets another AWS account call the alias:

```ts [infra/release.ts]
export const access = new resources.LambdaResourcePolicy("shop:access", {
  config: {
    ResourceArn: "arn:aws:lambda:eu-north-1:123456789012:function:shop:live",
    Policy: {
      Version: "2012-10-17",
      Statement: [
        {
          Sid: "partner",
          Effect: "Allow",
          Principal: { AWS: "arn:aws:iam::210987654321:root" },
          Action: "lambda:InvokeFunction",
          Resource: "arn:aws:lambda:eu-north-1:123456789012:function:shop:live",
        },
      ],
    },
  },
});
```

| Parameter | Description |
| :--- | :--- |
| `ResourceArn` | Required and fixed. The whole ARN of a function, a version or an alias. Each has a policy of its own |
| `Policy` | Required. The policy as an object, up to 20,480 characters. Each statement needs a different `Sid` |

**Don't use this for a function that has a trigger in Notation.** API Gateway, EventBridge and other triggers add their statements to the policy of the function without a qualifier. So do the AWS console and `aws lambda add-permission`.

- Deploy fails if there is a policy already. It can't protect a statement that someone adds at the same moment.
- Deploy puts back a statement that someone changed or removed. It never removes a statement that it didn't write. **If it finds one, an update and a destroy fail and name it.** Add the statement to your code, or remove it from the function.
- If a deploy is interrupted during an update, a later update or destroy can also name a statement that the interrupted one added. Remove it from the function if it is yours and you don't need it.
- **Lambda accepts the principal `"*"`, which lets every AWS account use the function.** Name the accounts, or limit `"*"` with a `Condition`.
- Deploy refuses a change of `ResourceArn`, because it would take access away from those who have it now.
- If a deploy is interrupted during the create, the next one refuses the policy that it finds. Delete it if it is yours, then deploy again.

The output `StatementIds` lists the `Sid` of each statement that deploy wrote.

The tests use the policy of a function, and give access only to its own account. The policy of an alias or a version, and calls from another account, are untested.

Deploy needs the permissions `PutResourcePolicy`, `AddPermission`, `RemovePermission`, `GetResourcePolicy`, `GetPolicy` and `DeleteResourcePolicy` of `lambda`.

### Layer version permission

This lets another AWS account add a version of a layer to its functions:

```ts [infra/invoices.ts]
export const shareFonts = new lambda.LambdaLayerVersionPermission("fonts:partner", {
  config: {
    LayerName: "shop-fonts",
    VersionNumber: 3,
    StatementId: "partner",
    Principal: "210987654321",
  },
});
```

| Parameter | Description |
| :--- | :--- |
| `LayerName` | Required. The name of the layer, not its ARN |
| `VersionNumber` | Required. The number of the version. A new version isn't shared |
| `StatementId` | Required. 1 to 100 letters, digits, `-` and `_`. It must be unique for the version |
| `Principal` | Required. The ID of an account, or `"*"` |
| `OrganizationId` | With the principal `"*"`, only the accounts of this organization can use the version |

- **`"*"` without `OrganizationId` shares the version with every AWS account.**
- All parameters are fixed. Deploy refuses to change them, because that would take the version away from those who can use it now. To share another version or to change who can use it, add a permission with a new ID and a new `StatementId`, then remove the old one.
- **Don't take `VersionNumber` from a `LambdaLayerVersion` whose archive changes.** Each change publishes a new version, and deploy then refuses to replace the permission.
- After you remove the permission, functions that already use the version keep it.
- Deploy fails if the version has a statement with the same ID. It can't see whether someone else changed who the statement is for.
- If a deploy is interrupted during the create, the next one refuses the statement that it finds. Remove it if it is yours, then deploy again.

The tests share a version with the account that owns it. Another account, `"*"` and `OrganizationId` are untested.

Deploy needs the permissions `AddLayerVersionPermission`, `GetLayerVersionPolicy` and `RemoveLayerVersionPermission` of `lambda`.

## Reference

### Runtime declaration options

`$lambda(config)` accepts `LambdaDeclarationConfig`:

| Option | Description |
| :--- | :--- |
| `id` | Required `NameSafe<Id>` string identifying the function |
| `event` | Optional `() => LambdaEvent` thunk returning an `apiGateway`, `sqs`, or `eventBridge` trigger |
| `env` | Optional `() => EnvVars` thunk returning an object literal with static keys read via `fn.env()` |
| `policy` | Optional `() => PolicyStatement[]` thunk returning IAM statements for the execution role |
| `runtime` | Optional `Runtime` identifier; defaults to `"nodejs22.x"` |
| `timeout` | Optional `number` for maximum execution duration in seconds; defaults to `3` |
| `memory` | Optional `number` for memory allocation in MB; defaults to `128` |
| `concurrency` | Optional `number` for reserved concurrent executions |

`id` must be `1` to `64` characters matching `[A-Za-z0-9_-]`, and changing it replaces the function. `concurrency` accepts `0` or greater, where `0` stops all invocations.

`timeout` is a whole number from `1` to `1800`, and `memory` from `128` to `10240`. An AWS account can have a lower limit for memory. When you remove either option, the next deploy returns the function to the default.

### External function options

`lambda(config)` accepts `LambdaConfig`:

| Option | Description |
| :--- | :--- |
| `id` | Required `NameSafe<Id>` string identifying the function |
| `code` | Required `{ type: "file" \| "zip"; path: string }` object or `BundleLike` from `bundle()` |
| `handler` | Optional `string` naming the exported handler; defaults to `"handler"` |
| `runtime` | Optional `Runtime` identifier; defaults to `"nodejs22.x"` |
| `timeout` | Optional `number` for maximum execution duration in seconds; defaults to `3` |
| `memory` | Optional `number` for memory allocation in MB; defaults to `128` |
| `concurrency` | Optional `number` for reserved concurrent executions |

`code` accepts a source file to zip, a prebuilt `.zip` archive, or a `bundle()` built with `platform: "node"`. `id` must be `1` to `64` characters matching `[A-Za-z0-9_-]`, and changing it replaces the function.

### Resource group properties

`lambda()` returns a `LambdaGroup` (detectable with `isLambdaGroup(value)`):

| Property | Description |
| :--- | :--- |
| `fn` | Underlying `LambdaFunction` resource accepting `.contribute()` |
| `role` | Underlying `LambdaIamRole` execution role resource |
| `policy` | `LambdaRolePolicy`, the role's inline policy, accepting `.contribute()` |
| `logGroup` | Underlying `LambdaLogGroup` resource |

Deploy generates the log group's name, such as `/aws/lambda/<app>--<stage>--<id>-log-group-1a2b3c4d`, and sets the function's `LoggingConfig.LogGroup` to it. The log group has `retentionInDays: 30`. A log group that a deployment already has keeps its name, which may be `/aws/lambda/<FunctionName>`.

Deploy creates the log group and the inline policy before the function, so the function can't run before it is allowed to write its logs. Destroy deletes the function before the log group and the policy.

`LambdaLogGroup` accepts as `retentionInDays` only the values in the CloudWatch Logs log group blueprint: 1, 3, 5, 7, 14, 30, 60, 90, 120, 150, 180, 365, 400, 545, 731, 1096, 1827, 2192, 2557, 2922, 3288 and 3653. A deploy reads each log group from AWS. When a log group has a retention that isn't in this list, such as one set outside notation to a value that AWS added after the blueprint, the deploy warns:

```
! aws:lambda:orders:log-group
  retentionInDays has a value that Notation doesn't accept: Invalid type: Expected (1 | 3 | 5 | …) but received 2
```

The deploy then sets the log group's retention to the configured value, or removes it when `retentionInDays` isn't set. Notation follows the blueprint, so it accepts a new value in config only after the blueprint lists it.

`retentionInDays: null`, or no `retentionInDays`, means that the log group's events never expire. A log group whose events never expire is read with `retentionInDays: null`, so a deploy compares the retention in AWS with the config even when one side has none:

| Config | Log group in AWS | Deploy |
| :--- | :--- | :--- |
| `30` | no retention | Puts a retention of 30 days |
| not set | `30` | Deletes the retention policy |
| not set | no retention | Nothing |

An account-level retention policy overrides the retention of each log group that it selects. While one applies to a log group, a deploy doesn't compare the log group's retention with the config. The deploy still sends a retention that you change in the config, and AWS uses it when the policy stops applying.

`LambdaLogGroup` also accepts `kmsKeyId`, which must be the ARN of a KMS key, and `tags`, with at most 50 entries. A key ID, an alias name or a tag that CloudWatch Logs refuses fails before the deploy calls AWS.

### Trigger builders

`@notation/aws/lambda` exports three trigger builders and an infra mapping helper:

| Helper | Description |
| :--- | :--- |
| `apiGateway.schema(body)` | Decoupled HTTP trigger with `.authSchema(claims?)` for JWT routes |
| `apiGateway.bind(api).defineRoute(options)` | Self-bound HTTP route on an `api()` group |
| `sqs.schema(schema)` | Decoupled SQS trigger wired via `eventSourceMapping()` |
| `sqs.bind(queue, options?)` | Self-bound SQS subscription with `SqsOptions` |
| `eventBridge.schema(detail)` | Decoupled EventBridge trigger for `rule()` or `schedule()` |
| `eventBridge.bind(bus).defineRule(options)` | Self-bound EventBridge pattern rule |
| `eventBridge.defineSchedule(options)` | Self-bound EventBridge schedule on the `"default"` bus |

Pass `null` to `apiGateway.schema(null)` to reject request bodies, and pass a `StandardSchemaV1` validator to `eventBridge.schema(detail)` for `rule()` or `null` for `schedule()`.

### Payload decoding

Calling `await fn.decode(item)` validates incoming payloads against the declared schema and returns a shallow copy with parsed fields:

| Source | Behaviour |
| :--- | :--- |
| API Gateway | Decodes optional base64 JSON `body` and validates JWT `claims` when configured |
| SQS | Parses `record.body` as JSON on one `SQSRecord` and returns `{ ...record, body }` |
| EventBridge | Validates `event.detail` directly without JSON parsing and returns `{ ...event, detail }` |

If JSON parsing, JWT claim extraction, or schema validation fails, `decode()` throws `DecodeError` with `part` (`"body" | "claims" | "detail"`) and `issues` (`ReadonlyArray<StandardSchemaV1.Issue>`, empty when JSON parsing fails).

### Derived types

`@notation/aws/lambda` exports these types for `$lambda` declarations and policies:

| Type | Description |
| :--- | :--- |
| `Lambda<E, Env>` | Return handle exposing `id`, `env()`, and `decode()` |
| `LambdaHandler<typeof fn>` | Derives the Lambda `event` and return type from a `$lambda` declaration |
| `LambdaEnv<typeof fn>` | Extracts `Readonly<Env>` with refs and derived values resolved to `string` |
| `EnvVars` | `Record<string, Input<string> \| CredentialRef<string>>` |
| `PolicyStatement<R>` | IAM statement supporting `Input<string>` values in `Resource` and `NotResource` |

`LambdaHandler<typeof fn>` maps each trigger to its AWS event and return type (`APIGatewayProxyEventV2` or `APIGatewayJWTProxyEventV2<JwtClaims>` returning `ApiGatewayResult`, `SQSEvent` returning `void` or `SQSBatchResponse`, `EventBridgeEvent` returning `void | Promise<void>`, or `unknown`). `PolicyStatement<R = Input<string>>` resolves `R` to `string` in `ResolvedPolicyStatement`.

### Standalone handler types

`@notation/aws/lambda` exports standalone handler types for `lambda()` and custom bundles:

| Type | Description |
| :--- | :--- |
| `ApiGatewayHandler` | HTTP v2 handler returning `ApiGatewayResult \| Promise<ApiGatewayResult>` |
| `ApiGatewayResult` | `APIGatewayProxyResultV2<object \| number \| boolean \| null>` |
| `JWTAuthorizedApiGatewayHandler<ClaimsType>` | Handler typed with `APIGatewayJWTProxyEventV2<ClaimsType>` |
| `APIGatewayJWTProxyEventV2<T>` | HTTP v2 event with `requestContext.authorizer.jwt.claims` typed as `T` |
| `JwtClaims` | Raw API Gateway JWT claims map |
| `SqsHandler` | Standard SQS handler returning `void \| Promise<void>` |
| `SqsBatchHandler` | Batch-failure SQS handler taking `SQSBatchResponse` |
| `EventBridgeHandler<TypeDescription, DetailType>` | EventBridge rule handler returning `void \| Promise<void>` |
| `EventBridgeScheduleHandler` | Alias for `EventBridgeHandler<"Scheduled Event", any>` |
| `DynamoDbStreamHandler` | DynamoDB stream handler returning `void \| Promise<void>` |
| `DynamoDbBatchHandler` | Batch-failure DynamoDB stream handler taking `DynamoDBBatchResponse` |
