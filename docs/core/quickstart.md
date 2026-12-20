# Quickstart

Deploy an HTTP API and Lambda function to AWS. Notation keeps track of the resources it creates in a managed state store on Cloudflare, so you can deploy the same app from another machine.

## Prerequisites

Set up both accounts before you start:

| Prerequisite | Requirement |
| :--- | :--- |
| Node.js | Version `>=22.13` for `@notation/cli` |
| AWS credentials | `AWS_ACCESS_KEY_ID` and `AWS_SECRET_ACCESS_KEY`, or `AWS_PROFILE` |
| [AWS permissions](../providers/aws/overview.md#aws-permissions) | Create, update and delete IAM roles, Lambda functions, API Gateway APIs and CloudWatch log groups |
| [Cloudflare credentials](../providers/cloudflare/overview.md#credentials) | `CLOUDFLARE_ACCOUNT_ID` and `CLOUDFLARE_API_TOKEN` with `Workers Scripts: Edit` |

Export your target AWS region and your credentials before running CLI commands. If you use an AWS access key, export its two variables in place of `AWS_PROFILE`:

```sh [Terminal]
export AWS_REGION=us-east-1
export AWS_PROFILE="your-aws-profile"
export CLOUDFLARE_ACCOUNT_ID="your-cloudflare-account-id"
export CLOUDFLARE_API_TOKEN="your-cloudflare-api-token"
```

## Scaffold the project

`create-notation` installs the CLI, the AWS provider for the app and the Cloudflare provider for the state store.

Create a starter project in `./notation-starter`:

```sh [Terminal]
@pm.dlx("create-notation")
```

npm may warn that esbuild has an install script that isn't allowed to run. You can ignore the warning, because Notation doesn't need the script.

Open the project and initialise Git. Skip `git init` inside an existing repository.

```sh [Terminal]
cd notation-starter
git init
```

## Project files

The starter separates project config, infrastructure, and runtime handlers across `notation.config.ts`, `infra/api.ts`, and `runtime/todos.ts`.

The starter names the state store after your app. You can deploy with the generated `notation.config.ts` as it is:

```ts [notation.config.ts]
import * as cloudflare from "@notation/cloudflare/services";
import { defineConfig } from "@notation/core/config";
import { secrets } from "@notation/std/stateless";

export default defineConfig({
  app: "notation-starter",
  entry: "infra/api.ts",
  state: cloudflare.stateStore({
    name: "notation-starter-state",
    token: new secrets.Dotenv("state-token", {
      config: { path: ".env", key: "NOTATION_STATE_TOKEN" },
    }),
  }),
  defaultStage: "dev",
});
```

Inspect the generated application files:

::code-group

```ts [runtime/todos.ts]
import { $lambda, apiGateway, type LambdaHandler } from "@notation/aws/lambda";
import { api } from "./utils";

export const lambda = $lambda({
  id: "todos",
  timeout: 5,
  event: () => apiGateway.schema(null),
});

const todos = await api.get<any[]>("/todos");

export const handler: LambdaHandler<typeof lambda> = async () => {
  return todos;
};
```

```ts [runtime/utils.ts]
export const api = {
  get: async <T = any>(path: string) => {
    const res = await fetch(`https://jsonplaceholder.typicode.com${path}`);
    return res.json() as Promise<T>;
  },
};
```

```ts [infra/api.ts]
import { api, router } from "@notation/aws/api-gateway";
import { lambda as todos } from "runtime/todos";

const todoApi = api({ id: "todo-api" });
const todoRouter = router(todoApi);

todoRouter.get("/todos", () => todos);
```

```json [package.json]
{
  "private": true,
  "name": "notation-starter",
  "scripts": {
    "compile": "notation compile",
    "dashboard": "notation dashboard",
    "deploy": "notation deploy",
    "destroy": "notation destroy",
    "notation": "notation",
    "viz": "notation viz",
    "watch": "notation watch"
  },
  "devDependencies": {
    "@types/node": "^22.13.4"
  }
}
```

::

During the infrastructure build, Notation strips handler logic from `runtime/todos.ts` so `api.get("/todos")` runs only inside AWS Lambda.

## Create the state store

::box{green}

:tint[The next command is the first that changes your accounts. Before you run it, check that:]

- [ ] `echo $AWS_REGION` prints your region

  :tint[If not, run the [exports](#prerequisites) again in this terminal.]

- [ ] `aws sts get-caller-identity` shows the user or role that has the AWS permissions

  :tint[If not, check `AWS_PROFILE` or your access key, or run `aws sso login` for an SSO profile. Skip this check if you don't have the AWS CLI.]

- [ ] This command prints your `workers.dev` subdomain:

  ```sh [Terminal]
  curl "https://api.cloudflare.com/client/v4/accounts/$CLOUDFLARE_ACCOUNT_ID/workers/subdomain" \
    -H "Authorization: Bearer $CLOUDFLARE_API_TOKEN"
  ```

  :tint[If not, open **Workers & Pages** in the Cloudflare dashboard and look for **Your subdomain**. If it's there, check your account ID and API token.]

- [ ] `git check-ignore .env` prints `.env`

  :tint[If not, run `git init` or add `.env` to `.gitignore`. Notation saves your state token there only if Git ignores the file.]

::

`notation deploy` can create the store on the first deploy. To preview the AWS changes first, deploy just the [state store](./state.md#remote-state-managed-cloudflare-store):

```sh [Terminal]
@pm.run("notation", "state deploy")
```

Confirm the store deployment if prompted. For a new store, Notation generates a [state token](./state.md#remote-state-state-token) if `NOTATION_STATE_TOKEN` is missing from `.env` and saves it there. Notation uses this token to connect to the store and your Cloudflare API token to create the Worker.

Check that `notation.config.ts` now includes the Worker's `url`. If the CLI prints the URL instead, add `url` alongside `name` and `token`. Commit the config, keep `.env` private and back up the token securely.

## Preview changes

`notation plan` reads the state for `notation-starter:dev` and previews the changes without modifying AWS resources.

Inspect the deployment plan:

```sh [Terminal]
@pm.run("notation", "plan")
```

The output prints `Planning notation-starter:dev` followed by one `+ create` line per resource and a summary.

## Deploy to AWS

Deploying prints a recovery execution ID and provisions each resource in dependency order.

Deploy the `dev` stage:

```sh [Terminal]
@pm.run("notation", "deploy")
```

Notation prints `→ create` decisions and live lifecycle events (`…` and `✓`), then saves resource outputs in the store.

## Inspect the endpoint

Open the local dashboard to view deployed resources and copy your API Gateway URL.

Start the dashboard server:

```sh [Terminal]
@pm.run("dashboard")
```

Open `http://localhost:6682`, select `api:todo-api`, and copy the link under **Open in AWS console** (`https://<api-id>.execute-api.<region>.amazonaws.com`). Press `Ctrl+C` when finished.

Send a request to verify the live endpoint:

```sh [Terminal]
curl https://<api-id>.execute-api.<region>.amazonaws.com/todos
```

The Lambda function returns JSON from `jsonplaceholder.typicode.com` with status `200`. The API is public, so anyone who has the URL can call it until you [tear it down](#tear-down).

## Iterate with watch mode

Watch mode monitors project files and redeploys changes automatically.

Start the watcher:

```sh [Terminal]
@pm.run("watch")
```

Update `handler` in `runtime/todos.ts` to return only the first five items:

```ts [runtime/todos.ts]
export const handler: LambdaHandler<typeof lambda> = async () => {
  return todos.slice(0, 5);
};
```

Save the file, wait for the redeploy to complete, and re-run `curl` against `/todos` to see five items. Press `Ctrl+C` to stop watching; editing `notation.config.ts` exits `watch` with code `1` so you can restart cleanly.

## Tear down

Remove the AWS resources for `notation-starter:dev` and their state records:

```sh [Terminal]
@pm.run("destroy")
```

`destroy` leaves the state store running because other stages can share it. To finish cleaning up this tutorial, delete the `notation-starter-state` Worker in Cloudflare once no stage needs its data.
