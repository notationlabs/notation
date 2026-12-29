# Quickstart

Create an HTTP API and a Lambda function in Blood, run them on your machine, and then deploy them to AWS.

You need Blood 0.0.23, a C compiler and Git. The [deploy step](#deploy-to-aws) lists what else you need for AWS.

## Install

The install script builds two commands from source, `notation` and `sim`, and puts them in `~/.notation/bin`:

```sh [Terminal]
curl -fsSL https://raw.githubusercontent.com/notationlabs/notation/HEAD/blood/install.sh -o install.sh
sh install.sh
export PATH="$HOME/.notation/bin:$PATH"
```

Add the `export` line to your shell profile. Run the script again to update the commands.

## Create an app

```sh [Terminal]
notation new todos
cd todos
```

The app is a Blood package with one dependency, the package `notation`. Blood fetches it from Git at the same version as your commands:

```blood [package.blood]
Package {
    name: "todos"
    entry: "todos.main"
    deps: [
        Dep {
            name: "notation"
            source: .Git { url: "https://github.com/notationlabs/notation.git", tag: "v0.40.0", path: "blood/packages/notation" }
            caps: [.Clock, .Env, .Fs, .Net, .Process, .Stdio]
        }
    ]
}
```

`caps` lists what the package may use on your computer. `notation new` also writes `package.lock`, which pins the exact commit. Commit both files.

## Run it locally

Send a request to the route with the [simulator](../cli/sim.md):

```sh [Terminal]
sim GET /todos
```

```text [output]
todos GET /todos
  return 200 [{"id":1,"userId":1,"title":"Try the simulator","completed":true}]
```

Run the app's tests:

```sh [Terminal]
blood test
```

Then list the resources that a deploy would create:

```sh [Terminal]
notation plan
```

These commands work without a cloud account. Commands contact AWS only if you add `--live`.

## Project files

::code-group

```blood [main.blood]
namespace todos

pub fn main() needs { std.sys.Env, std.sys.Stdio } {
    let app = notation.App { name: "todos", default_stage: "dev" }
    provide { notation.aws.Provider.Program, notation.Infra.Program(app) } {
        infra()
    }
}
```

```blood [infra/api.blood]
namespace todos

pub fn infra() needs { notation.aws.Infra } {
    notation.Infra.offer(notation.Offer {
        service: "todos.Todos", kind: "Lambda", contributions: [],
    })
    let api = notation.aws.api(id: "todo-api")
    api.get("/todos", runtime.todos.lambda_with(timeout: .Some(5)))
}
```

```blood [runtime/todos.blood]
namespace todos.runtime

@derive(notation.aws.Lambda)
pub fn todos() -> Vec<todos.Todo> needs { todos.Todos } fails { todos.Unavailable } {
    todos.Todos.list()?
}
```

```blood [shared/todos.blood]
namespace todos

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

```blood [todos_tests.blood]
namespace todos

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
        provide { notation.aws.Provider.Program, notation.Infra.Program(notation.App { name: "todos", default_stage: "dev" }) } {
            infra()
        }
        let app = std.json.decode<notation.Manifest>(std.sys.Stdio.Capture.stdout_text()?)?
        assert app.resources.any({ resource => resource.id == "api-route:todo-api:GET /todos" })
    }
}
```

```blood [workspace.blood]
Workspace { members: [".", ".notation/*"] }
```

::

| File                  | What it does                                                                        |
| :-------------------- | :---------------------------------------------------------------------------------- |
| `main.blood`          | Names the app and chooses its cloud provider                                        |
| `infra/api.blood`     | Declares the API and connects the route to the function                             |
| `runtime/todos.blood` | The Lambda function                                                                 |
| `shared/todos.blood`  | The service `Todos`. `Todos.Live` runs on AWS and `Todos.Sim` runs in the simulator |
| `todos_tests.blood`   | Tests the function and the route                                                    |
| `workspace.blood`     | Lets Blood build the programs that `notation` writes to `.notation/`                |

## Deploy to AWS

If you plan to deploy with a colleague or CI, set up a [shared store](./state.md) before the first live deploy. Switching stores later does not transfer deployment history.

Install Clang and Zig to build the Lambda executable. Blood packages it as a ZIP. Live requests also require curl 8.3 or newer. Your AWS account needs [these permissions](../providers/aws/overview.md). Then set your region and credentials:

```sh [Terminal]
export AWS_REGION=us-east-1
export AWS_PROFILE="your-aws-profile"
```

If you use an access key, set `AWS_ACCESS_KEY_ID` and `AWS_SECRET_ACCESS_KEY` in place of `AWS_PROFILE`. Preview the changes and deploy them:

```sh [Terminal]
notation plan --live
notation deploy --live
```

With local state, Deploy records what it created in `.notation/workflows.db`. **Keep this file**, because Deploy needs it to update or delete the resources.

Look up the address of the API with the AWS CLI, and call it:

```sh [Terminal]
aws apigatewayv2 get-apis --query 'Items[].[Name,ApiEndpoint]' --output table
curl https://<api-id>.execute-api.<region>.amazonaws.com/todos
```

The function returns todos from `jsonplaceholder.typicode.com`. The API is public until you [delete it](#tear-down).

## Deploy on each edit

```sh [Terminal]
notation watch --live
```

Change `todos` to return only the first five items:

```blood [runtime/todos.blood]
@derive(notation.aws.Lambda)
pub fn todos() -> Vec<todos.Todo> needs { todos.Todos } fails { todos.Unavailable } {
    let items = todos.Todos.list()?
    if items.len() > 5 { items.slice(0, 5) } else { items }
}
```

Save the file, wait for the deploy to finish, and call the API again. Press `Ctrl+C` to stop. If you change `package.blood`, the app name, the stage or the store, start `watch` again.

## Tear down

Delete the resources of the stage `dev`:

```sh [Terminal]
notation destroy --live
```
