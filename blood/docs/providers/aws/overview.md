# AWS Overview

Deploy AWS serverless infrastructure alongside your Blood handlers with Notation Deploy. The namespace `notation.aws` derives execution roles, least-privilege IAM policies, and typed event contracts from your declarations, while exposing low-level AWS resource kinds when you need direct control.

## Set up a project

[Install the CLI](../../cli/overview.md#install) and create an app:

```sh [Terminal]
notation new orders
cd orders
```

The app keeps its [state](../../core/state.md) in a local SQLite file. Choose shared state before the first deployment if several machines will manage the stage.

## AWS credentials

Offline commands such as `notation compile`, `notation plan`, and `sim` do not contact AWS. Commands that read or modify cloud state – `notation plan --live`, `notation deploy --live`, `notation watch --live`, and `notation destroy --live` – resolve credentials in this order:

- **Named profiles** – Setting `AWS_PROFILE` runs `aws configure export-credentials --format process` through the AWS CLI and takes precedence over exported keys.
- **Environment variables** – Exporting `AWS_ACCESS_KEY_ID` and `AWS_SECRET_ACCESS_KEY`, plus optional `AWS_SESSION_TOKEN` for temporary credentials, authenticates directly without the AWS CLI.
- **Default AWS CLI credentials** – When neither `AWS_PROFILE` nor environment keys are set, Deploy asks the AWS CLI for its default credential source.

For an app in TypeScript, Deploy uses exported keys in the same way. It asks the AWS SDK in the app for all other credentials, so you don't need the AWS CLI. The SDK also finds sources that the AWS CLI doesn't export, such as the role of a container.

The native AWS client signs requests with `curl`, so your environment needs curl 8.3.0 or newer with `--aws-sigv4` and `--variable` support. Deploy caches profile sessions in memory and refreshes temporary credentials within five minutes of expiration.

## AWS region

Deploy has no fallback region, so commands that contact AWS stop when `AWS_REGION` is unset. Export `AWS_REGION`, and optionally `AWS_PROFILE`, in your shell before running live commands:

```sh [Terminal]
export AWS_REGION=eu-west-2
export AWS_PROFILE=dev
```

If you authenticate with static or temporary keys instead of a profile, export `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY`, and optional `AWS_SESSION_TOKEN` in the same shell session.

## Account and region of a stage

Deploy the built-in AWS resources of a stage to the same account and region. IAM resources can use any region in the same AWS partition and account. Notation saves the account and region in [state](../../core/state.md) on the first deploy. `plan`, `deploy` and `destroy` compare them with `AWS_REGION` and your credentials, and stop before they read or change a resource if they differ:

```text
shop:dev is deployed to AWS account 123456789012 in eu-west-2, but AWS_REGION is us-east-1.
```

Set `AWS_REGION`, or the credentials, back to the values in the message and run the command again. To move a stage, destroy it in the old region and deploy it in the new one, or deploy a second stage there. A stage can move freely while it has no AWS resources in its state.

Notation calls AWS STS (`GetCallerIdentity`) to verify the credentials before deployment and when the signing keys change. An unchanged plan of an existing AWS stage also needs STS. No IAM permission is needed for this call. A stage without AWS resources skips it.

### State without a region

A stage from an earlier release gets its account and region from the ARNs in its state. Some records have no ARN, for example the record of a create that was interrupted. If the state doesn't say where such a resource is, the command names it and asks you to confirm the current account and region. Check in the AWS console that the resource is there, then type the value at the prompt or pass it:

```sh [Terminal]
notation deploy --live --confirm-target 123456789012/eu-west-2
```

Check every resource named in the message. A wrong confirmation can leave a resource behind. A retired instance is the old copy of a resource that a deploy replaced. If the message names a retired instance, check where the old copy lives.

During cleanup, `destroy` can delete the resources it can locate and keep an unfinished create whose location is unknown. Check where that create ran, then run `destroy` there and confirm the target.

### Stage in several regions

An earlier release could deploy the same stage in a second region. `plan` and `deploy` then stop with a list of the resources in each place. To clean up, run `destroy` in each listed account and region. If a replacement spans regions, start where the retired instance lives. Each run keeps records for the other locations and exits with `1` while resources remain elsewhere. After removing regional resources, finish any remaining IAM roles in their own accounts.

## AWS permissions

Deploy calls AWS using your identity, so your user or role needs permission for each resource action. This IAM policy covers a deployment with a Lambda function, execution role, inline log policy, log group, and HTTP API from first deploy through destroy. Replace `123456789012` with your AWS account ID, `eu-west-2` with your region, and `orders` with your app name:

```json [notation-deploy-policy.json]
{
  "Version": "2012-10-17",
  "Statement": [
    {
      "Effect": "Allow",
      "Action": [
        "iam:CreateRole",
        "iam:GetRole",
        "iam:DeleteRole",
        "iam:UpdateRole",
        "iam:UpdateAssumeRolePolicy",
        "iam:PutRolePolicy",
        "iam:GetRolePolicy",
        "iam:DeleteRolePolicy"
      ],
      "Resource": "arn:aws:iam::123456789012:role/orders--*"
    },
    {
      "Effect": "Allow",
      "Action": "iam:PassRole",
      "Resource": "arn:aws:iam::123456789012:role/orders--*",
      "Condition": {
        "StringEquals": { "iam:PassedToService": "lambda.amazonaws.com" }
      }
    },
    {
      "Effect": "Allow",
      "Action": "iam:CreateServiceLinkedRole",
      "Resource": "arn:aws:iam::123456789012:role/aws-service-role/ops.apigateway.amazonaws.com/AWSServiceRoleForAPIGateway"
    },
    {
      "Effect": "Allow",
      "Action": [
        "lambda:CreateFunction",
        "lambda:GetFunction",
        "lambda:GetFunctionCodeSigningConfig",
        "lambda:UpdateFunctionCode",
        "lambda:UpdateFunctionConfiguration",
        "lambda:DeleteFunction",
        "lambda:AddPermission",
        "lambda:GetPolicy",
        "lambda:RemovePermission"
      ],
      "Resource": "arn:aws:lambda:eu-west-2:123456789012:function:orders--*"
    },
    {
      "Effect": "Allow",
      "Action": [
        "logs:CreateLogGroup",
        "logs:PutRetentionPolicy",
        "logs:DeleteRetentionPolicy",
        "logs:DeleteLogGroup"
      ],
      "Resource": "arn:aws:logs:eu-west-2:123456789012:log-group:/aws/lambda/orders--*"
    },
    {
      "Effect": "Allow",
      "Action": "logs:DescribeLogGroups",
      "Resource": "*"
    },
    {
      "Effect": "Allow",
      "Action": [
        "apigateway:GET",
        "apigateway:POST",
        "apigateway:PATCH",
        "apigateway:DELETE"
      ],
      "Resource": [
        "arn:aws:apigateway:eu-west-2::/apis",
        "arn:aws:apigateway:eu-west-2::/apis/*"
      ]
    }
  ]
}
```

- **API Gateway** – AWS generates API IDs dynamically, so this statement covers all HTTP APIs in the region.
- **Role passing** – AWS checks `iam:PassRole` when Deploy creates a Lambda function with its execution role.
- **Service-linked role** – Creating the first API Gateway HTTP API in an account requires `iam:CreateServiceLinkedRole`. Deploy does not manage that role, so destroy leaves it in the account.
- **Additional services** – Add `sqs:*` actions for [AWS SQS](./sqs.md), `events:*` actions for [Amazon EventBridge](./event-bridge.md), and `lambda:*EventSourceMapping` or `lambda:*FunctionConcurrency` actions when you declare queues, rules, or reserved concurrency.

## Wire the provider and deploy

Provide `notation.aws.Provider.Program` alongside `notation.Infra.Program` in `main.blood`, then split your app across `shared/`, `runtime/`, and `infra/`:

::code-group

```blood [main.blood]
namespace orders

pub fn main() needs { std.sys.Env, std.sys.Stdio } {
    let app = notation.App {
        name: "orders",
        default_stage: "dev",
    }
    provide {
        notation.aws.Provider.Program,
        notation.Infra.Program(app),
    } {
        infra()
    }
}
```

```blood [shared/schema.blood]
namespace orders

@derive(std.Json)
pub struct NewOrder {
    pub order_id: str
    pub quantity: u64
}

@derive(std.Json)
pub struct OrderAccepted {
    pub order_id: str
    pub accepted: bool
}
```

```blood [runtime/orders.blood]
namespace orders.runtime

@derive(notation.aws.Lambda)
pub fn create_order(order: orders.NewOrder) -> orders.OrderAccepted {
    orders.OrderAccepted {
        order_id: order.order_id.clone(),
        accepted: true,
    }
}
```

```blood [infra/api.blood]
namespace orders

pub fn infra() needs { notation.aws.Infra } {
    let api = notation.aws.api(id: "orders")
    api.post("/orders", runtime.create_order.lambda())
}
```

::

Helpers that declare AWS resources write `needs { notation.aws.Infra }`, which bundles `notation.Infra` and `notation.aws.Provider`.

Preview the graph locally and test the route with `sim` before contacting AWS:

```sh [Terminal]
notation plan
sim POST /orders '{"order_id":"ord_123","quantity":2}'
```

When the local plan looks right, inspect the live plan and deploy to AWS. Install the [Lambda build tools](../../cli/compile.md) before running a live plan or deploy:

```sh [Terminal]
notation plan --live
notation deploy --live
```

Keep the state database and use the same account, region, app name, and stage until you run `notation destroy --live`.

## Add permissions or variables to a function

Declare a function handle once, then attach extra environment bindings or IAM statements before or after wiring triggers:

```blood [infra/orders.blood]
namespace orders

pub fn infra() needs { notation.aws.Infra } {
    let queue = Orders.queue()
    let processor = notation.aws.lambda(
        id: "process-orders",
        code: .File("external/process-orders.mjs"),
    )
    processor.add_env([("ORDERS_QUEUE_URL", .Output(queue.url()))])
    processor.add_policy([queue.grant([.SendMessage])])
}
```

See [AWS Lambda](./lambda.md) for the full declaration and external function API.

## Reference

### Provider types

The namespace `notation.aws` exports these core provider definitions:

| Item | Description |
| :--- | :--- |
| `notation.aws.Provider` | Service representing AWS resource declarations in an infra program |
| `notation.aws.Provider.Program` | Layer supplied in `main()` to enable AWS declarations |
| `notation.aws.Infra` | Effect bundle combining `notation.Infra` and `notation.aws.Provider` |

### Service guides

Use these guides for each high-level AWS construct in `notation.aws`:

| Guide | Scope |
| :--- | :--- |
| [AWS Lambda](./lambda.md) | `@derive(notation.aws.Lambda)`, external functions, environment variables, and IAM policies |
| [API Gateway](./api-gateway.md) | HTTP APIs, routes, CORS, stage settings, and JWT authorizers |
| [AWS SQS](./sqs.md) | Standard and FIFO queues, batch consumers, and dead-letter queues |
| [Amazon EventBridge](./event-bridge.md) | Event buses, typed detail patterns, rules, and schedules |

### Registered resource kinds

The native AWS provider handles these resource kind identifiers:

| Resource kind | Description |
| :--- | :--- |
| `aws/lambda/LambdaFunction` | Lambda function code, runtime, memory, timeout, and environment |
| `aws/lambda/LambdaIamRole` | IAM execution role with a `lambda.amazonaws.com` trust policy |
| `aws/lambda/LambdaRolePolicy` | Inline IAM policy attached to a Lambda execution role |
| `aws/lambda/LambdaRolePolicyAttachment` | Managed policy attachment on a Lambda execution role |
| `aws/lambda/LambdaLogGroup` | CloudWatch Logs group with a `/aws/lambda/` prefix and retention |
| `aws/lambda/LambdaFunctionConcurrency` | Reserved concurrent executions on a Lambda function |
| `aws/lambda/LambdaPermission` | Resource-based invoke permission for AWS services |
| `aws/lambda/LambdaEventSourceMapping` | Event source mapping with batching and scaling options |
| `aws/apiGateway/Api` | API Gateway v2 HTTP API |
| `aws/apiGateway/Stage` | API Gateway v2 stage |
| `aws/apiGateway/LambdaIntegration` | `AWS_PROXY` integration between an HTTP API and a Lambda function |
| `aws/apiGateway/Route` | API Gateway v2 route targeting an integration and optional authorizer |
| `aws/apiGateway/Authorizer` | API Gateway v2 JWT authorizer |
| `aws/sqs/Queue` | Standard or FIFO SQS queue and redrive policy |
| `aws/eventBridge/EventBus` | Custom EventBridge event bus |
| `aws/eventBridge/DefaultEventBus` | Account built-in `"default"` event bus, read without modifying or deleting |
| `aws/eventBridge/rule` | EventBridge pattern rule or schedule expression with targets |

### Resource identifiers

Every AWS construct requires a logical `id` of 1 to 64 ASCII letters, digits, hyphens, or underscores. Changing an `id` replaces the AWS resource on the next deploy.

### Physical names

Top-level AWS resources generate stage-scoped physical names in the form `<app>--<stage>--<base>-<hash>`, truncated to each service limit:

| Resource kind | Max length |
| :--- | :--- |
| `aws/lambda/LambdaFunction` | 64 characters on `FunctionName` |
| `aws/lambda/LambdaIamRole` | 64 characters on `RoleName` |
| `aws/eventBridge/rule` | 64 characters on `Name` |
| `aws/sqs/Queue` | 80 characters on `QueueName` |
| `aws/apiGateway/Api` | 128 characters on `Name` |
| `aws/eventBridge/EventBus` | 256 characters on `Name` |
| `aws/lambda/LambdaLogGroup` | 512 characters on `logGroupName` |

`aws/lambda/LambdaLogGroup` always starts with `/aws/lambda/`. `aws/sqs/Queue` preserves the `.fifo` suffix when `fifo` is enabled. `aws/eventBridge/DefaultEventBus` always targets `"default"`. See [Physical names](../../core/physical-names.md) for naming details.
