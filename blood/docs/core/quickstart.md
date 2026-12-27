# Quickstart

Run a request through the shop, watch the message reach its consumer, then change the infrastructure and inspect the plan. The local exercise needs no AWS or Cloudflare account. To start without a source checkout, [create your own app](#start-your-own-app).

## Build the commands

Start in the root of the Notation repository with Blood 0.0.23 and a C compiler on your path. Build one command at a time in the Blood workspace.

```sh [Terminal]
cd blood
blood pkg fetch
mkdir -p .out
blood build notation.cli.main -o .out/notation
blood build notation.sim.main -o .out/sim
export PATH="$PWD/.out:$PATH"
cd examples/shop
```

The example lives in `blood/examples/shop`. The `notation` in `.out` is the native CLI. The npm package named `notation` is a different project.

## Send an order

Run the POST route with a JSON body.

```sh [Terminal]
sim POST /orders '{"id":"1","item":"tea"}'
```

Checkout returns as soon as it has sent the order. The simulator then runs the subscribed Lambda.

```text [Output]
checkout POST /orders {"id":"1","item":"tea"}
  send   sqs-queue:orders {"id":"1","item":"tea"}
  return 200 {"item":"tea","status":"accepted"}

ship {"id":"1","item":"tea"}
  return {"item":"tea","status":"shipped"}
```

Try `cake` in place of `tea`. The API returns 409 and the queue receives nothing. Now try `piano`. Checkout accepts the order, but shipping fails. The [SQS subscription](../providers/aws/sqs.md) eventually sends that message to `orders-failed`.

## Inspect a local deploy

The shop also declares Cloudflare resources. Give the declaration program a placeholder account ID for this local exercise.

```sh [Terminal]
CLOUDFLARE_ACCOUNT_ID=local notation plan
CLOUDFLARE_ACCOUNT_ID=local notation deploy
CLOUDFLARE_ACCOUNT_ID=local notation plan
```

The first plan lists the resources to create. The native CLI writes the local deployment to `.notation/fake`. The next plan compares the same declarations with those records. A local deploy assumes provider operations succeed. It cannot check permissions or tell you what is running in an account.

Open `infra/shop.blood`. Change the timeout on `ship` from 30 to 40 seconds, leaving the queue visibility timeout at 60. Plan again. The plan should name the shipping Lambda and show its new timeout. Restore 30 when you finish.

Remove the local deployment.

```sh [Terminal]
CLOUDFLARE_ACCOUNT_ID=local notation destroy
```

## Start your own app

Use Blood 0.0.23, a C compiler and Node.js 22.13 or newer. Start in a new directory outside the Notation repository. Pass `--blood` to `create-notation` 0.6.0 or later. Omitting the flag creates a TypeScript app.

```sh [Terminal]
@pm.dlx("create-notation@latest todos --blood")
cd todos
@pm.run("plan")
@pm.run("sim", "GET /todos")
```

The starter installs `@notation/blood`, the TypeScript CLI and the providers. It builds the native tools under `.notation/sdk`. Run the `tools` script again after cloning the project or changing the SDK. The app lives under `app/`.

The function asks a service for a list of todos.

```blood [todos.blood]
@derive(aws.Lambda)
pub fn todos() -> Vec<starter.Todo> needs { starter.Todos } fails { starter.Unavailable } {
    starter.Todos.list()?
}
```

`Todos.Sim` supplies one example. `Todos.Live` fetches the list from JSONPlaceholder. You can edit either implementation in `app/shared/todos.blood`.

## Deploy the starter

**The following commands create real resources.** Install Clang, Zig and zip. Set up [AWS credentials](../providers/aws/overview.md) for the Lambda and API, and [Cloudflare credentials](../providers/cloudflare/overview.md) for the shared store. Check the name in `app/main.blood` and choose an unused store name for a new project.

Initialise Git with `git init` in the project if it isn't already in a repository. The CLI checks that Git ignores `app/.env` before writing the state token. Start with the store so you can preview the app before deploying it.

```sh [Terminal]
@pm.run("notation", "state deploy --live")
@pm.run("notation", "plan --live")
@pm.run("notation", "deploy --live")
```

The first command saves a generated token in the ignored file `app/.env`. Keep it private. Commit the verified URL in `app/main.blood` so other machines can find the [same store](./state.md). Inspect the plan before running the last command.

To remove the app's tracked resources, run the following command. The shared state Worker remains available to the other stages.

```sh [Terminal]
@pm.run("notation", "destroy --live")
```
