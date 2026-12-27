# AWS

A request to the orders app crosses three AWS services. API Gateway checks a token, Lambda accepts the order and EventBridge delivers it to the subscribers. You can follow that path locally before giving the CLI access to AWS.

## Run the orders app

Build [`notation` and `sim`](../../core/quickstart.md) and change into `blood/examples/orders`. Run the status handler first. Then send a basket with an invented identity.

```sh [Terminal]
sim GET /status
sim POST /orders '{"total":52500,"address":{"street":"A","country":"FR"}}' --claims '{"sub":"ann","scope":"orders:write"}'
notation plan
```

In the trace, look for `fulfil` and `review`. Lower the total to 5000. Only `fulfil` should receive the new order. The local plan shows the [Lambda functions](./lambda.md), [API routes](./api-gateway.md), [rules](./event-bridge.md) and permissions behind those calls.

## Declare infrastructure

```blood [main.blood]
namespace orders

pub fn main() needs { std.sys.Env, std.sys.Stdio } {
    let app = notation.App {
        name: "orders",
        default_stage: "dev",
        typescript_cli: "../../../packages/cli/dist/index.js",
    }
    provide {
        aws.Provider.Program,
        notation.Infra.Program(app),
    } {
        infra()
    }
}
```

`notation.Infra.Program` collects the graph. `aws.Provider.Program` lets `infra()` declare AWS resources. Write `needs { aws.Infra }` on a helper that needs both. A function that only sends to a [queue](./sqs.md) needs the queue service alone.

The example's `typescript_cli` path points into the repository. Projects with a locally installed `@notation/cli` can use the [default path](../../core/project-config.md).

## Use your account

For live deployments, set `AWS_REGION` explicitly. For a named profile, install the AWS CLI with [`configure export-credentials`](https://docs.aws.amazon.com/cli/latest/reference/configure/export-credentials.html) and sign in to that profile.

```sh [Terminal]
export AWS_REGION=eu-west-2
export AWS_PROFILE=dev
aws sts get-caller-identity
notation plan --live
```

The native client signs requests with curl. It needs support for `--aws-sigv4` and `--variable`. An explicit `AWS_PROFILE` takes precedence over environment keys. Without a named profile, you can supply `AWS_ACCESS_KEY_ID` and `AWS_SECRET_ACCESS_KEY` together, plus `AWS_SESSION_TOKEN` for temporary credentials. Without keys the client asks the AWS CLI for its default credentials.

The deployment identity needs permission to manage each declared resource, including the functions' IAM roles and policies. The [AWS permissions example](../../../../docs/providers/aws/overview.md#aws-permissions) lists actions for the same provider resources in TypeScript. These are separate from the permissions that Notation puts on each running function.

## Deploy a stage

A live plan builds the functions. Install the [Lambda build tools](../../cli/compile.md) first. Review the plan and the app's [state location](../../core/state.md). The issuer in the orders example is illustrative. Use your own issuer and audience before testing a protected route on AWS.

```sh [Terminal]
notation deploy --live
notation plan --live
```

Keep the state database and use the same account, region, app name and stage until you remove the resources. Run `notation destroy --live` when you finish the exercise.
