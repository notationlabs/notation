# AWS Overview

`@notation/aws` deploys AWS serverless infrastructure in TypeScript alongside your application handlers. High-level constructs derive IAM roles, least-privilege policies, and typed event contracts automatically, while `@notation/aws/resources` exposes low-level AWS SDK resources when you need direct control.

## Set up a project

Follow the [Quickstart](../../core/quickstart.md) to create a project and deploy it. `create-notation` adds every file and package that an AWS project needs, including the Cloudflare provider for the [managed state store](../../core/state.md#remote-state-managed-cloudflare-store).

The first deploy needs AWS and [Cloudflare credentials](../cloudflare/overview.md#credentials), because it creates the state store. Once you commit the store URL, teammates and CI need only the [state token](../../core/state.md#remote-state-state-token) and AWS credentials to deploy this app.

## AWS credentials

Offline commands such as `notation compile` and `notation viz` do not contact AWS. Commands that read or update cloud state (`notation plan`, `notation deploy`, `notation watch`, and `notation destroy`) use the standard AWS SDK v3 credential provider chain:

- **Named profiles** – Configured via `AWS_PROFILE` and `~/.aws/credentials` or `~/.aws/config`, including AWS SSO profiles.
- **Environment variables** – Configured via `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY`, and optional `AWS_SESSION_TOKEN`.
- **IAM roles** – Provided automatically via OIDC or instance metadata in CI/CD runners, EC2 instances, or ECS tasks.

## AWS region

`@notation/aws` has no fallback region, so commands that contact AWS stop when `AWS_REGION` is unset:

```sh [Terminal]
@pm.run("notation", "plan")
#^! AWS_REGION is not set. Set it to the region that Notation deploys AWS resources to, such as AWS_REGION=eu-north-1.
```

Export `AWS_REGION`, and optionally `AWS_PROFILE`, in your shell:

```sh [Terminal]
export AWS_REGION=eu-north-1
export AWS_PROFILE=dev
```

## Account and region of a stage

Deploy the built-in AWS resources of a stage to the same account and region. IAM resources can use any region in the same AWS partition and account. Notation saves the account and region in [state](../../core/state.md) on the first deploy. `plan`, `deploy` and `destroy` compare them with `AWS_REGION` and your credentials, and stop before they read or change a resource if they differ:

```text
shop:dev is deployed to AWS account 123456789012 in eu-north-1, but AWS_REGION is us-east-1.
```

Set `AWS_REGION`, or the credentials, back to the values in the message and run the command again. To move a stage, destroy it in the old region and deploy it in the new one, or deploy a second stage there. A stage can move freely while it has no AWS resources in its state.

Notation calls AWS STS (`GetCallerIdentity`) to verify the credentials before deployment and when the signing keys change. An unchanged plan of an existing AWS stage also needs STS. No IAM permission is needed for this call. A stage without AWS resources skips it.

### State without a region

A stage from an earlier release gets its account and region from the ARNs in its state. Some records have no ARN, for example the record of a create that was interrupted. If the state doesn't say where such a resource is, the command names it and asks you to confirm the current account and region. Check in the AWS console that the resource is there, then type the value at the prompt or pass it:

```sh [Terminal]
@pm.run("notation", "deploy --confirm-target 123456789012/eu-north-1")
```

Check every resource named in the message. A wrong confirmation can leave a resource behind. A retired instance is the old copy of a resource that a deploy replaced. If the message names a retired instance, check where the old copy lives.

During cleanup, `destroy` can delete the resources it can locate and keep an unfinished create whose location is unknown. Check where that create ran, then run `destroy` there and confirm the target.

### Stage in several regions

An earlier release could deploy the same stage in a second region. `plan` and `deploy` then stop with a list of the resources in each place. To clean up, run `destroy` in each listed account and region. If a replacement spans regions, start where the retired instance lives. Each run keeps records for the other locations and exits with `1` while resources remain elsewhere. After removing regional resources, finish any remaining IAM roles in their own accounts.

## AWS permissions

Notation calls AWS with your credentials, so your user or role needs permission for each call. This IAM policy covers the Lambda function, execution role, log group and HTTP API of the [Quickstart](../../core/quickstart.md), from the first deploy to `destroy`. Replace `123456789012` with your AWS account ID, `us-east-1` with your region and `notation-starter` with your `app`:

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
        "iam:PutRolePolicy",
        "iam:GetRolePolicy",
        "iam:DeleteRolePolicy"
      ],
      "Resource": "arn:aws:iam::123456789012:role/notation-starter--*"
    },
    {
      "Effect": "Allow",
      "Action": "iam:PassRole",
      "Resource": "arn:aws:iam::123456789012:role/notation-starter--*",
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
      "Resource": "arn:aws:lambda:us-east-1:123456789012:function:notation-starter--*"
    },
    {
      "Effect": "Allow",
      "Action": [
        "logs:CreateLogGroup",
        "logs:PutRetentionPolicy",
        "logs:DeleteLogGroup"
      ],
      "Resource": "arn:aws:logs:us-east-1:123456789012:log-group:/aws/lambda/notation-starter--*"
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
        "arn:aws:apigateway:us-east-1::/apis",
        "arn:aws:apigateway:us-east-1::/apis/*"
      ]
    }
  ]
}
```

- **API Gateway** – AWS generates API IDs, so this statement allows changes to every HTTP and WebSocket API in the region.
- **`iam:PassRole`** – AWS checks this permission when Notation creates the function with its execution role.
- **`iam:CreateServiceLinkedRole`** – When you create the first API in an AWS account, API Gateway uses your permissions to create [its service-linked role](https://docs.aws.amazon.com/apigateway/latest/developerguide/using-service-linked-roles.html). Notation doesn't manage this role, so `destroy` leaves it in the account.
- **Other resources** – DynamoDB tables, S3 buckets, SQS queues, SNS topics, EventBridge rules, EventBridge Scheduler schedules, JWT authorizers, tags and reserved concurrency use more calls, so add permissions for the ones you use.

The policy allows every call that AWS CloudTrail recorded while Notation deployed, updated and destroyed the Quickstart. That deploy ran with wider permissions, so the policy hasn't been tested on its own.

## Example

Start from a Quickstart project. This example uses `valibot`, which `create-notation` doesn't install:

```sh [Terminal]
@pm.add("valibot")
```

Add `runtime/orders.ts` with a `$lambda` declaration and its handler, and replace `infra/api.ts` to route requests to it. If you have deployed the starter, the next deploy deletes its `/todos` API, because the new `infra/api.ts` doesn't declare it:

::code-group

```ts [runtime/orders.ts]
import { $lambda, apiGateway, DecodeError, type LambdaHandler } from "@notation/aws/lambda";
import * as v from "valibot";

const CreateOrder = v.object({
  item: v.string(),
  quantity: v.pipe(v.number(), v.integer(), v.minValue(1)),
});

export const lambda = $lambda({
  id: "create-order",
  event: () => apiGateway.schema(CreateOrder),
});

export const handler: LambdaHandler<typeof lambda> = async (event) => {
  try {
    const { body } = await lambda.decode(event);
    return { statusCode: 201, body: JSON.stringify({ created: body }) };
  } catch (error) {
    if (!(error instanceof DecodeError)) throw error;
    return { statusCode: 400, body: JSON.stringify({ issues: error.issues }) };
  }
};
```

```ts [infra/api.ts]
import { api, router } from "@notation/aws/api-gateway";
import { lambda as createOrder } from "../runtime/orders";

const ordersApi = api({ id: "orders-api" });
router(ordersApi).post("/orders", () => createOrder);
```

::

Deploy the API, Lambda, IAM execution role, and CloudWatch log group to your default stage. The API is public, so anyone who has its URL can call it:

```sh [Terminal]
@pm.run("notation", "deploy")
```

Notation compiles runtime modules separately from infrastructure declarations (see [Modules](../../core/modules.md)).

## Optional services

Each AWS service needs its own AWS SDK client. `@notation/aws` installs the clients of the main services, whose classes are in `@notation/aws/resources`. The other services are optional, so you install a package for each one that you use. The package has the name of the service, such as `@notation/blueprints-aws-codeconnections` for [CodeConnections](./codeconnections.md):

```sh [Terminal]
@pm.add("@notation/blueprints-aws-codeconnections")
```

Then import the classes from the path of the service:

```ts [infra/github.ts]
import { CodeConnectionsConnection } from "@notation/aws/resources/codeconnections";
```

Without the package, the import fails and names the package and the version to install. The page of each optional service names its package and its path.

**Keep the package installed until deploy has deleted the resources of the service.** When you remove a resource from your code, the next deploy still needs the package to delete it. If the package is missing, deploy prints a warning and leaves the resource in AWS. Install the package again and deploy to delete it.

## Extending constructs

High-level constructs return resource groups whose underlying resources accept `.contribute()` overrides when you need to attach environment variables, IAM statements, or SDK fields:

```ts [infra/orders.ts]
import { lambda } from "@notation/aws/lambda";
import { queue } from "@notation/aws/sqs";
import * as v from "valibot";

export const orderQueue = queue({
  id: "orders",
  schema: v.object({ orderId: v.string() }),
});

const orderProcessor = lambda({
  id: "process-orders",
  code: { type: "file", path: "dist/process-orders.js" },
});

orderProcessor.fn.contribute({
  Environment: { Variables: { ORDER_QUEUE_URL: orderQueue.url } },
});

orderProcessor.policy.contribute({
  PolicyDocument: { Statement: [orderQueue.grant(["SendMessage"])] },
});
```

## Reference

### Package subpaths

`@notation/aws` exposes each AWS service and resource layer under its own subpath export:

| Export | Description |
| :--- | :--- |
| `@notation/aws/lambda` | [AWS Lambda](./lambda.md) declarations, resources, and event mappings |
| `@notation/aws/api-gateway` | [API Gateway](./api-gateway.md) APIs, routers, and JWT authorizers |
| `@notation/aws/sqs` | [AWS SQS](./sqs.md) queues and dead-letter configuration |
| `@notation/aws/event-bridge` | [Amazon EventBridge](./event-bridge.md) buses, rules, and schedules |
| `@notation/aws/resources` | Low-level AWS SDK resource classes of the main services |
| `@notation/aws/resources/<service>` | Resource classes of an [optional service](#optional-services) |

### Lambda resources

Import `lambda` from `@notation/aws/resources` for low-level Lambda resource classes when authoring [custom resources](../../authoring/resources.md) or overriding unsupported SDK fields:

| Resource | Description |
| :--- | :--- |
| `LambdaFunction` | Lambda function code, runtime, memory, timeout, and environment |
| `LambdaIamRole` | IAM execution role with a `lambda.amazonaws.com` trust policy |
| `LambdaRolePolicy` | Inline IAM policy attached to a Lambda execution role |
| `LambdaRolePolicyAttachment` | Attaches `AWSLambdaBasicExecutionRole` to a Lambda execution role |
| `LambdaLogGroup` | CloudWatch Logs group with a generated name that starts with `/aws/lambda/`, and retention |
| `LambdaFunctionConcurrency` | Reserved concurrent executions on a Lambda function |
| `LambdaPermission` | Resource-based invoke permission for services such as API Gateway or EventBridge |
| `LambdaEventSourceMapping` | Event source mapping with batching and scaling options |

### API Gateway resources

Import `apiGateway` from `@notation/aws/resources` for low-level API Gateway v2 HTTP API classes:

| Resource | Description |
| :--- | :--- |
| `Api` | API Gateway v2 HTTP API |
| `Stage` | API Gateway v2 stage |
| `LambdaIntegration` | `AWS_PROXY` integration between an HTTP API and a Lambda function |
| `Route` | API Gateway v2 `METHOD /path` route targeting an integration and optional authorizer |
| `RouteAuth` | API Gateway v2 JWT authorizer |

`api()` provisions an `Api` with `ProtocolType: "HTTP"` and a `$default` `Stage` with `AutoDeploy: true`. `jwtAuthorizer()` creates a `RouteAuth` with `AuthorizerType: "JWT"`.

### DynamoDB resources

Import `dynamodb` from `@notation/aws/resources` for `Table`, which manages a table with its indexes and settings (see [AWS DynamoDB](./dynamodb.md)).

### S3 resources

Import `s3` from `@notation/aws/resources` for S3 classes (see [AWS S3](./s3.md)):

| Resource | Description |
| :--- | :--- |
| `Bucket` | S3 bucket with its public access block, object ownership, encryption, versioning and tags |
| `BucketPolicy` | The policy of an S3 bucket |

### SQS resources

Import `sqs` from `@notation/aws/resources` for `Queue`, which manages standard or FIFO SQS queues, redrive policies, and deduplication settings.

### SNS resources

Import `sns` from `@notation/aws/resources` for `Topic`, which manages standard or FIFO topics (see [AWS SNS](./sns.md)).

### EventBridge resources

Import `eventBridge` from `@notation/aws/resources` for low-level EventBridge classes:

| Resource | Description |
| :--- | :--- |
| `EventBus` | Custom EventBridge event bus |
| `DefaultEventBus` | Reads the account's built-in `"default"` event bus without modifying or deleting it |
| `EventBridgeRule` | EventBridge pattern rule or schedule expression with targets and retry policy |

### EventBridge Scheduler resources

Import `scheduler` from `@notation/aws/resources` for `Schedule`, which calls one target at a rate, on a cron expression or once (see [EventBridge Scheduler](./scheduler.md)).

### Resource identifiers

Every AWS construct requires a name-safe `id` of 1 to 64 (`ID_MAX_LENGTH`) characters matching `[A-Za-z0-9_-]`. Changing an `id` replaces the AWS resource on the next [deploy](../../cli/deploy.md).

### Physical names

Top-level AWS resources generate stage-scoped physical names in the form `<app>--<stage>--<base>-<instance>`, truncated to each service limit:

| Resource | Max length |
| :--- | :--- |
| `LambdaFunction` | `64` characters on `FunctionName` |
| `LambdaIamRole` | `64` characters on `RoleName` |
| `EventBridgeRule` | `64` characters on `Name` |
| `Queue` | `80` characters on `QueueName` |
| `Api` | `128` characters on `Name` |
| `EventBus` | `256` characters on `Name` |
| `Topic` | `256` characters on `Name` |

`LambdaLogGroup` generates a name that starts with `/aws/lambda/` (see [Lambda](./lambda.md#reference-resource-group-properties)), `Queue` preserves the `.fifo` suffix when `fifo: true`, as `Topic` does when `FifoTopic: true`, and `DefaultEventBus` always targets `"default"`. Nested resources such as `jwtAuthorizer()` omit the `<app>--<stage>--` prefix because their parent resource is already stage-scoped (see [Physical Names](../../core/physical-names.md)).
