# AWS Lambda

Deploy AWS Lambda functions written in Blood alongside their event triggers, environment bindings, limits, and IAM policies with Notation Deploy. Deriving `notation.aws.Lambda` generates typed `lambda()`, `lambda_with()`, and `handle()` helpers for each function.

For project setup, AWS credentials, and IAM deploy permissions, see [AWS Overview](./overview.md).

Pair a shared order type and error, a Blood handler that enqueues accepted orders onto SQS, and an HTTP route in `infra/`:

::code-group

```blood [shared/orders.blood]
namespace orders

@derive(std.Json)
pub struct NewOrder {
    pub order_id: str
    pub quantity: u64
}

@derive(std.Json)
pub struct Receipt {
    pub order_id: str
    pub status: str
}

@derive(std.Json, notation.Error)
@notation.Error(status: 409)
pub struct OutOfStock {
    pub order_id: str
}

@derive(notation.aws.Queue)
@notation.aws.Queue(id: "orders")
pub service Orders {
    fn send(order: NewOrder)
}
```

```blood [runtime/create_order.blood]
namespace orders.runtime

/// Accepts an order and places it on the orders queue.
@derive(notation.aws.Lambda)
pub fn create_order(
    order: orders.NewOrder,
) -> orders.Receipt needs { orders.Orders } fails { orders.OutOfStock } {
    if order.quantity == 0 {
        fail orders.OutOfStock { order_id: order.order_id.clone() }
    }
    orders.Orders.send(order)
    orders.Receipt {
        order_id: order.order_id.clone(),
        status: "accepted",
    }
}
```

```blood [infra/orders.blood]
namespace orders

pub fn infra() needs { notation.aws.Infra } {
    let _ = Orders.queue()
    let create = runtime.create_order.lambda_with(
        timeout: .Some(10),
        memory: .Some(256),
    )
    let api = notation.aws.api(id: "orders")
    api.post("/orders", create)
}
```

::

Because `create_order` writes `needs { orders.Orders }`, declaring `Orders.queue()` automatically injects the queue URL environment variable and `sqs:SendMessage` permission into the function's role.

By default, Deploy derives the logical ID from the function's path – `create_order` becomes `create_order`, and `orders.runtime.orders.create` becomes `orders-create`. Pass `id: .Some("create-order")` to `lambda_with()` to keep an existing ID after renaming a function. Reuse the returned `notation.aws.Function` handle whenever several triggers invoke the same Lambda.

## Environment variables

Declare `needs { notation.aws.Env }` on a handler to read variables bound through `env` on `lambda_with()`, `notation.aws.lambda()`, or `add_env()`:

::code-group

```blood [runtime/greeting.blood]
namespace orders.runtime

@derive(notation.aws.Lambda)
pub fn greeting() -> str needs { notation.aws.Env } fails { notation.aws.MissingVariable } {
    let title = notation.aws.Env.get("STORE_TITLE")?
    "Welcome to $title"
}
```

```blood [infra/greeting.blood]
namespace orders

pub fn infra() needs { notation.aws.Infra } {
    let api_key = notation.env(id: "payments-key", key: "PAYMENTS_API_KEY", version: .Some("v1"))
    let page = runtime.greeting.lambda_with(env: [("STORE_TITLE", .Text("Orders"))])
    page.add_env([("API_KEY", .Secret(api_key))])
}
```

::

Variable names must be distinct within a function, start with an ASCII letter, and contain at least two letters, digits, or underscores. Deploy refuses any function whose serialized environment variables exceed AWS Lambda's 4,096-byte limit. `notation.aws.Env.get` fails with `notation.aws.MissingVariable` if the handler reads a name that was not declared.

When you bind a [credential](../../core/secrets.md) with `.Secret(...)`, state records its source and version rather than its plaintext value. Updating an unrelated variable preserves the existing secret value in Lambda. Drift detection catches a deleted key, though it cannot detect that a value under the same key changed outside Deploy. Change the credential version and deploy again to rotate or restore the secret value.

The local simulator resolves `.Text(...)` bindings and stops when a handler reads an unresolved output or credential. Use a `.Text(...)` value when exercising that code path with `sim`.

## IAM policies

Every Lambda receives an execution role trusting `lambda.amazonaws.com`, a CloudWatch Logs group with 30-day retention, and an inline role policy allowing `logs:CreateLogStream` and `logs:PutLogEvents` on that log group. Deploy creates the log group and inline policy before the function, and destroys the function before the log group and policy.

The plan lists each resource separately. For a function named `notify`, the log group has the ID `aws:lambda:notify:log-group`. Deleting the group loses its logs, so deploy asks for approval first.

Services like `notation.aws.Queue` and `notation.aws.EventBus` supply their own least-privilege grants when a function needs them. Add extra statements with `policy` on `lambda_with()` or `notation.aws.lambda()`, or by calling `add_policy()` on a function handle:

```blood [infra/notify.blood]
namespace orders

pub fn infra() needs { notation.aws.Infra } {
    let queue = Orders.queue()
    let notify = notation.aws.lambda(
        id: "notify",
        code: .File("external/notify.mjs"),
        env: [("ORDERS_URL", .Output(queue.url()))],
        policy: [queue.grant([.SendMessage])],
    )
    notify.add_policy([
        notation.aws.grant(["sqs:GetQueueAttributes"], queue.arn()),
    ])
}
```

Each entry in `policy` is an IAM statement JSON value produced by `notation.aws.grant()`, a resource `.grant()` helper, or `notation.value(...)` when you need extra fields such as `Condition`.

## Limits

Set timeout, memory, and reserved concurrency through `lambda_with()` or `notation.aws.lambda()`:

```blood [infra/workers.blood]
namespace orders

pub fn infra() needs { notation.aws.Infra } {
    let fulfill = runtime.fulfill.lambda_with(
        timeout: .Some(30),
        memory: .Some(256),
        concurrency: .Some(4),
    )
}
```

For queue consumers, keep the queue's [visibility timeout](./sqs.md) longer than the function timeout. Setting `concurrency: .Some(0)` stops all invocations of the function.

## Results and errors

HTTP handlers return a JSON-serializable value or a `notation.Response`. Errors deriving `notation.Error` map to their configured HTTP status code and JSON body, such as `409` for `OutOfStock` above. See [API Gateway](./api-gateway.md) for parameter extraction and response builders.

For SQS consumers, a failed invocation marks only that message as failed in `batchItemFailures`, so Lambda retries it without dropping valid messages from the same batch. For EventBridge rules and schedules, a failure causes Lambda to report the invocation as an error so EventBridge can apply the rule's retry policy.

## Deployment size

[Lambda limits](https://docs.aws.amazon.com/lambda/latest/dg/gettingstarted-limits.html) apply to the complete archive. Notation uploads directly, so keep the ZIP at or below 50 MiB and the uncompressed contents including layers under 250 MiB. A large executable can fit after compression. Allow memory on the build machine for the input and compressed data. During upload, the CLI also encodes the archive as base64 in JSON.

## External code

Use `notation.aws.lambda()` to deploy handlers written in another language, prebuilt `.zip` archives, or Node [bundles](../../authoring/bundles.md). Paths are relative to your app directory:

```blood [infra/external.blood]
namespace orders

pub fn infra() needs { notation.aws.Infra } {
    let api = notation.aws.api(id: "orders")

    let pricing = notation.aws.lambda(
        id: "pricing",
        code: .File("external/pricing.py"),
        runtime: "python3.12",
        handler: "lookup",
    )
    api.get("/pricing/{item}", pricing)

    let webhook_bundle = notation.bundle(
        id: "webhook-bundle",
        platform: .Node,
        entry: "external/webhook.ts",
    )
    let webhook = notation.aws.lambda(
        id: "webhook",
        code: .Bundle(webhook_bundle),
        memory: .Some(256),
        timeout: .Some(15),
    )
    api.post("/webhooks", webhook)
}
```

For `.File("external/pricing.py")`, Deploy archives the file as a zip and sets the AWS handler to `pricing.lookup`. For `.Bundle(...)`, the bundle platform must be `.Node`, and Deploy sets the handler to `index.<handler>`.

External functions created with `notation.aws.lambda()` return `notation.aws.Function<()>` and receive the raw AWS event. Use `notation.aws.lambda_for<Order>(...)` when an external function subscribes to a typed [SQS queue](./sqs.md) or [EventBridge event](./event-bridge.md).

## Build and runtime target

`notation compile` builds each Blood handler as an `arm64` Linux executable named `bootstrap` and packages it for the `provided.al2023` runtime. When switching an existing deployment from TypeScript to Blood, expect the function's architecture, runtime, handler, and code archive to change while preserving the logical ID and connected triggers. See [Moving from TypeScript](../../core/moving-from-typescript.md) and [notation compile](../../cli/compile.md).

## If the signing configuration read fails

Blood can find the function and still fail to read its code signing configuration. In that case Blood reports the read error and keeps the function in state. Check access to the configuration and retry before requesting a replacement.

## Reference

### Derive outputs

`@derive(notation.aws.Lambda)` generates three items for a function:

| Item | Description |
| :--- | :--- |
| `{fn}.lambda()` | Declares the Lambda with default `notation.aws.LambdaOptions` |
| `{fn}.lambda_with(options)` | Declares the Lambda with custom `notation.aws.LambdaOptions` |
| `{fn}.handle(request)` | Adapter invoked by the Lambda runtime API and simulator |

### Function options

`notation.aws.LambdaOptions` configures functions declared with `lambda_with()`:

| Option | Description |
| :--- | :--- |
| `id` | Logical function ID overriding the path-derived default |
| `timeout` | Maximum execution duration in seconds |
| `memory` | Memory allocation in megabytes |
| `concurrency` | Reserved concurrent executions |
| `env` | List of `(name, notation.aws.Variable)` environment bindings |
| `policy` | List of IAM statement JSON values for the execution role |

`timeout` accepts `1` to `900` seconds and defaults to `3` in AWS. `memory` accepts `128` to `10240` MB and defaults to `128` in AWS. `id` must be 1 to 64 ASCII letters, digits, hyphens, or underscores; changing it replaces the function.

### External function options

`notation.aws.ExternalLambda` configures `notation.aws.lambda()` and `notation.aws.lambda_for<E>()`:

| Option | Description |
| :--- | :--- |
| `id` | Required logical function ID |
| `code` | Required `notation.aws.LambdaCode` source |
| `handler` | Exported handler function name |
| `runtime` | AWS Lambda runtime identifier |
| `timeout` | Maximum execution duration in seconds |
| `memory` | Memory allocation in megabytes |
| `concurrency` | Reserved concurrent executions |
| `env` | List of `(name, notation.aws.Variable)` environment bindings |
| `policy` | List of IAM statement JSON values for the execution role |

`handler` defaults to `"handler"` and `runtime` defaults to `"nodejs22.x"`. External functions omit `Architectures` in the AWS request so Lambda selects the runtime default.

### Code variants

`notation.aws.LambdaCode` selects how Deploy packages an external function:

| Variant | Description |
| :--- | :--- |
| `.File(path)` | Single source file archived with its original file name |
| `.Zip(path)` | Prebuilt zip archive containing the handler and dependencies |
| `.Bundle(bundle)` | Output of `notation.bundle` targeting `.Node` |

### Environment variable bindings

`notation.aws.Variable` represents values passed to `env` and `add_env()`:

| Variant | Description |
| :--- | :--- |
| `.Text(str)` | Static string literal |
| `.Output(notation.Output)` | Deploy-time output reference from another resource |
| `.Joined(notation.Joined)` | Concatenated static text and output references |
| `.Derived(notation.Derived)` | Output value transformed at deploy time |
| `.Secret(notation.Credential)` | Credential reference resolved during deploy |

### Environment service

Handlers needing environment bindings declare `needs { notation.aws.Env }`:

| Item | Description |
| :--- | :--- |
| `notation.aws.Env.get(name)` | Returns the declared variable string or fails with `notation.aws.MissingVariable` |
| `notation.aws.MissingVariable` | Error struct carrying `name: str` |
| `notation.aws.Env.Live(names)` | Live layer enforcing the declared allowlist against `std.sys.Env` |
| `notation.aws.Env.Sim` | Simulator layer reading text bindings from the simulated call |

### Function handle and helpers

`notation.aws.Function<E, C = ()>` exposes its logical `id` and these methods:

| Function | Description |
| :--- | :--- |
| `function.arn()` | Output reference for `FunctionArn` |
| `function.name()` | Output reference for `FunctionName` |
| `function.add_env(entries)` | Adds `(str, notation.aws.Variable)` environment bindings |
| `function.add_policy(statements)` | Appends IAM statements to the inline role policy |
| `notation.aws.grant(actions, target)` | Builds an IAM `Allow` statement for `actions` on `target` |
| `notation.aws.policy(actions, target)` | Builds a `2012-10-17` IAM policy document with one `Allow` statement |
| `notation.aws.allow(id, actions, target)` | Contributes an IAM `Allow` policy to a function role policy |
| `notation.aws.offer_to_lambda(...)` | Offers an env variable and IAM grant to any Lambda needing a service |

`notation.aws.Function` derives `Copy`, so you can pass a handle to multiple routes, queues, or rules without cloning it.

### Provisioned resources

Each declared Lambda creates these resources in a `Lambda` group:

| Resource kind | Description |
| :--- | :--- |
| `aws/lambda/LambdaIamRole` | Execution role trusting `lambda.amazonaws.com` |
| `aws/lambda/LambdaLogGroup` | CloudWatch Logs group with `retentionInDays` set to `30` |
| `aws/lambda/LambdaRolePolicy` | Inline policy named `<id>-role-policy` with log stream permissions |
| `aws/lambda/LambdaFunction` | Function resource configured with `LogFormat: "Text"` |
| `aws/lambda/LambdaFunctionConcurrency` | Reserved concurrency resource created when `concurrency` is set |
