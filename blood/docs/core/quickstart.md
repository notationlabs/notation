# Quickstart

Deploy an HTTP API and Lambda function written in Blood to AWS with Notation Deploy. Deploy tracks the resources it creates in a managed state store on Cloudflare so you can update the same app from another machine.

## Prerequisites

Install the build tools and configure both cloud accounts before you start:

| Prerequisite | Requirement |
| :--- | :--- |
| Blood | Version 0.0.23 with a C compiler on your `PATH` |
| Node.js | Version 22.13 or newer |
| Cross-compilation tools | Clang, Zig, and `zip` for building Lambda deployment archives |
| AWS credentials | `AWS_ACCESS_KEY_ID` and `AWS_SECRET_ACCESS_KEY`, or `AWS_PROFILE` |
| [AWS permissions](../providers/aws/overview.md) | Create, update, and delete IAM roles, Lambda functions, API Gateway APIs, and CloudWatch log groups |
| [Cloudflare credentials](../providers/cloudflare/overview.md) | `CLOUDFLARE_ACCOUNT_ID` and `CLOUDFLARE_API_TOKEN` with `Workers Scripts: Edit` |
| Cloudflare subdomain | A `workers.dev` subdomain shown under **Workers & Pages** in the Cloudflare dashboard |

Export your target AWS region and credentials before running CLI commands. If you use an AWS access key, export its two variables in place of `AWS_PROFILE`:

```sh [Terminal]
export AWS_REGION=us-east-1
export AWS_PROFILE="your-aws-profile"
export CLOUDFLARE_ACCOUNT_ID="your-cloudflare-account-id"
export CLOUDFLARE_API_TOKEN="your-cloudflare-api-token"
```

## Scaffold the project

`create-notation` installs `@notation/blood`, the CLI, and the provider packages, then compiles the native CLI and simulator into `.notation/sdk/bin`.

Create a Blood starter project in `./todos`:

```sh [Terminal]
@pm.dlx("create-notation@latest todos --blood")
```

npm may warn that esbuild has an install script that is not allowed to run. You can ignore that warning because Deploy does not need it.

Initialise Git so the CLI can confirm that `app/.env` is ignored before saving your state token. Skip `git init` inside an existing repository.

```sh [Terminal]
cd todos
git init
```

Run the `tools` script later if you clone the project fresh or upgrade `@notation/blood`.

## Project files

The scaffold places the Blood application in `app/` and wraps CLI invocations in root `package.json` scripts. Choose an unused state store `name` in `app/main.blood` before deploying.

```blood [app/main.blood]
namespace starter

pub fn main() needs { std.sys.Env, std.sys.Stdio } {
    let store = notation.SharedState {
        name: "todos-state",
        token: .Generate(.Dotenv { path: ".env", key: "NOTATION_STATE_TOKEN" }),
    }
    let app = notation.App {
        name: "todos",
        default_stage: "dev",
        state: .Some(store),
        typescript_cli: "../node_modules/.bin/notation",
    }
    provide { aws.Provider.Program, notation.Infra.Program(app) } {
        infra()
    }
}
```

Inspect the generated application files:

::code-group

```blood [app/runtime/todos.blood]
namespace starter.runtime

@derive(aws.Lambda)
pub fn todos() -> Vec<starter.Todo> needs { starter.Todos } fails { starter.Unavailable } {
    starter.Todos.list()?
}
```

```blood [app/shared/todos.blood]
namespace starter

@derive(std.Json)
@std.Json(rename_all: "camelCase")
pub struct Todo {
    pub id: u64
    pub user_id: u64
    pub title: str
    pub completed: bool
}

@derive(std.Json, notation.Error)
@notation.Error(status: 502)
pub struct Unavailable {}

pub service Todos {
    fn list() -> Vec<Todo> fails { Unavailable }
}

pub layer Todos.Live: Todos needs { std.sys.Process } {
    fn list() -> Vec<Todo> fails { Unavailable } {
        let reply = std.sys.Process.run(std.sys.Command {
            program: "curl",
            args: ["-q", "--fail", "--silent", "--max-time", "4", "https://jsonplaceholder.typicode.com/todos"],
            cwd: "", stdout: .Capture, stderr: .Capture, timeout_ns: 0,
        }) ?? fail Unavailable {}
        std.json.decode<Vec<Todo>>(reply.stdout) ?? fail Unavailable {}
    }
}

pub layer Todos.Sim: Todos {
    fn list() -> Vec<Todo> fails { Unavailable } {
        [Todo { id: 1, user_id: 1, title: "Try the simulator", completed: true }]
    }
}
```

```blood [app/infra/api.blood]
namespace starter

pub fn infra() needs { aws.Infra } {
    notation.Infra.offer(notation.Offer {
        service: "starter.Todos", kind: "Lambda", contributions: [],
    })
    let api = aws.api(id: "todo-api")
    api.get("/todos", runtime.todos.lambda_with(timeout: .Some(5)))
}
```

```blood [app/todos_tests.blood]
namespace starter

test "GET /todos returns the todos" {
    provide { Todos.Sim } {
        assert runtime.todos.handle(notation.Request {}) is .Ok(body) && body.contains("Try the simulator")
    }
}

layer Todos.Down: Todos {
    fn list() -> Vec<Todo> fails { Unavailable } {
        fail Unavailable {}
    }
}

test "GET /todos fails if the todos can't be fetched" {
    provide { Todos.Down } {
        assert runtime.todos.handle(notation.Request {}) is .Failed(_)
    }
}

test "the app has a route for the todos" {
    provide { std.sys.Stdio.Capture, std.sys.Env.Test } {
        provide { aws.Provider.Program, notation.Infra.Program(notation.App { name: "todos", default_stage: "dev" }) } {
            infra()
        }
        let app = std.json.decode<notation.Manifest>(std.sys.Stdio.Capture.stdout_text()?)?
        assert app.resources.any({ resource => resource.id == "api-route:todo-api:GET /todos" })
    }
}
```

```blood [app/package.blood]
Package {
    name: "starter"
    entry: "starter.main"
    deps: [Dep { name: "notation" }]
}
```

```blood [workspace.blood]
Workspace {
    members: ["app", "app/.notation/*", ".notation/sdk/packages/notation"]
}
```

```json [package.json]
{
  "private": true,
  "name": "todos",
  "scripts": {
    "tools": "notation-build-tools",
    "test": "blood test app",
    "notation": "cd app && ../.notation/sdk/bin/notation",
    "compile": "cd app && ../.notation/sdk/bin/notation compile",
    "plan": "cd app && ../.notation/sdk/bin/notation plan",
    "dashboard": "cd app && ../.notation/sdk/bin/notation dashboard",
    "deploy": "cd app && ../.notation/sdk/bin/notation deploy",
    "destroy": "cd app && ../.notation/sdk/bin/notation destroy",
    "viz": "cd app && ../.notation/sdk/bin/notation viz",
    "watch": "cd app && ../.notation/sdk/bin/notation watch",
    "sim": "cd app && ../.notation/sdk/bin/sim"
  }
}
```

::

`Todos.Live` runs inside AWS Lambda when deployed, while `Todos.Sim` returns fixture data during local simulation.

## Create the state store

Before you deploy, check that:

::box{green}

- [ ] `echo $AWS_REGION` prints your region

  :tint[If not, run the [exports](#prerequisites) again.]

- [ ] `aws sts get-caller-identity` shows the right account

  :tint[Needs the AWS CLI. If it is wrong, check your exports.]

- [ ] `git check-ignore app/.env` prints `app/.env`

  :tint[If not, run `git init`.]

::

Deploy the [managed state store](./state.md) first so you can preview the AWS plan before provisioning resources:

```sh [Terminal]
@pm.run("notation", "state deploy --live")
```

Confirm the store deployment if prompted. For a new store, Deploy generates a state token when `NOTATION_STATE_TOKEN` is missing from `app/.env` and writes it there. Deploy uses that token to authenticate with the store Worker and uses your Cloudflare API token to create the Worker.

Verify that `app/main.blood` now pins the store Worker's `url`. If the CLI prints the URL instead, add `url` to `notation.SharedState` alongside `name` and `token`. Commit `app/main.blood`, keep `app/.env` private, and back up the token securely.

## Preview changes

Run a live plan to read state for `todos:dev` and preview AWS changes without modifying cloud resources:

```sh [Terminal]
@pm.run("notation", "plan --live")
```

The output prints `Planning todos:dev` followed by `+ create` lines for the API Gateway API, Lambda function, IAM role, role policy, log group, and route, ending with a summary.

## Deploy to AWS

Deploying compiles the Blood Lambda binary, packages `bootstrap` into a zip archive, and creates each resource in dependency order:

```sh [Terminal]
@pm.run("notation", "deploy --live")
```

Deploy prints `→ create` decisions and live lifecycle events, then saves resource outputs in the state store.

## Inspect the endpoint

Start the local dashboard against the live store to inspect deployed resources and copy the API Gateway URL:

```sh [Terminal]
@pm.run("notation", "dashboard --live")
```

Open `http://localhost:6682`, select `api:todo-api`, and copy the endpoint URL (`https://<api-id>.execute-api.<region>.amazonaws.com`). Press `Ctrl+C` when finished.

Send a request to verify the deployed Lambda:

```sh [Terminal]
curl https://<api-id>.execute-api.<region>.amazonaws.com/todos
```

The Lambda returns JSON from `jsonplaceholder.typicode.com` with HTTP status `200`. The endpoint is public until you [tear it down](#tear-down).

## Iterate with watch mode

Watch mode monitors workspace packages imported by your app and redeploys changes on save:

```sh [Terminal]
@pm.run("notation", "watch --live")
```

Update `todos` in `app/runtime/todos.blood` to return only the first five items:

```blood [app/runtime/todos.blood]
@derive(aws.Lambda)
pub fn todos() -> Vec<starter.Todo> needs { starter.Todos } fails { starter.Unavailable } {
    let items = starter.Todos.list()?
    if items.len() > 5 { items.slice(0, 5) } else { items }
}
```

Save the file, wait for the redeploy to finish, and re-run `curl` against `/todos` to see five items. Press `Ctrl+C` to stop watching. Editing `package.blood`, the app name, stage, or state store exits `watch` so you can restart cleanly.

## Simulate locally

You can test handlers and preview resource changes locally without AWS or Cloudflare calls.

Run the tests in `app/todos_tests.blood`. They call the handler with a layer in place of the real API, and check that the app declares the route:

```sh [Terminal]
@pm.run("test")
```

Run the route through the [simulator](../cli/sim.md), which supplies `Todos.Sim`:

```sh [Terminal]
@pm.run("sim", "GET /todos")
```

Run `plan` without `--live` to inspect the declaration graph against a local preview file under `.notation/fake`:

```sh [Terminal]
@pm.run("plan")
```

Omitting `--live` makes no cloud calls and cannot verify IAM permissions or detect live drift. Always pass `--live` when targeting real AWS or Cloudflare accounts.

## Tear down

Remove the AWS resources for `todos:dev` and their records from the state store:

```sh [Terminal]
@pm.run("notation", "destroy --live")
```

`destroy` leaves the state store Worker running because other stages can share it. To finish cleaning up, delete the `todos-state` Worker in Cloudflare once no stage needs its data.
