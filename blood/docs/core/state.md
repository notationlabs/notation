# State

Use a managed Cloudflare store so teammates and CI can update the same deployment. Notation Deploy records every resource's keys, parameters, outputs, and dependencies separately for each `<app>:<stage>`, while the machine running the CLI still makes the cloud API calls.

| Configuration             | Where state lives                                   |
| :------------------------ | :-------------------------------------------------- |
| Default app               | Local SQLite database at `.notation/workflows.db`   |
| Managed store with name   | Managed Cloudflare coordinator created for your app |
| Existing store with URL   | Existing coordinator at that HTTPS origin           |
| Stateless mode            | No deployment database                              |
| Preview without live flag | Local preview file under `.notation/fake/`          |

## Remote state

### Before sharing a stage

Choose the store before the first live deploy. A new coordinator starts empty. It cannot import the records in `.notation/workflows.db`. If the stage already has live resources, keep using the original database to manage them. To try shared state safely, use a separate stage and distinct cloud names. Keep the original configuration available for the local stage.

`plan`, `deploy`, `watch` and `destroy` stop if the shared store has no records of the stage and the local database on your machine has some. Without this check, a deploy would create every resource again. You can then do one of these:

- **Keep the resources** – Remove the shared store from `main.blood` and go on with the local database.
- **Start again in the shared store** – Remove the shared store from the config, run `notation destroy --live --stage <stage>` for the affected stage, add the store again and deploy. This deletes the resources and their data.
- **Ignore an old database** – Move `.notation/workflows.db` aside only if none of its stages still manage live resources.

Plan checks when it reads the stage. Deploy and destroy check under the stage lock, so they see records left by the previous holder. Watch checks on each stateful deploy.

If both stores have records for the stage, the command warns and uses only the shared store. Notation can only check the machine that you run it on, so a colleague or CI gets no message about your local database.

### Managed Cloudflare store

Declare a `notation.SharedState` separately from your infrastructure graph so Deploy can reach or provision the store before acquiring a deployment lock. Choose a Worker name with 1 to 63 lowercase letters, digits, or hyphens, and no leading or trailing hyphen.

To generate the token in `.env`, first check that Git ignores the file. `notation new` writes `.gitignore`. If you created the project outside a Git repository, run `git init` in the project first. Then run `git check-ignore .env`. It should print `.env`. If it prints nothing, add `.env` to `.gitignore` and make sure the file is untracked before continuing.

In the [Cloudflare quickstart](../providers/cloudflare/overview.md#quickstart) app, add `store` and `state: .Some(store)` to `main.blood` as shown below. Keep your existing app name, stage, providers and calls such as `jobs_infra()`.

```blood [main.blood]
namespace orders

pub fn main() needs { std.sys.Env, std.sys.Stdio } fails { notation.cloudflare.NoAccount } {
    let store = notation.SharedState {
        name: "orders-state",
        token: .Generate(.Dotenv { path: ".env", key: "NOTATION_STATE_TOKEN" }),
    }
    let app = notation.App {
        name: "orders",
        default_stage: "dev",
        state: .Some(store),
    }
    provide {
        notation.cloudflare.Provider.Program,
        notation.Infra.Program(app),
    } {
        infra()
    }
}
```

The Blood CLI includes the Worker bundle and loads the token from its declared source. Only TypeScript projects need the companion packages for provisioning.

1. **First deploy** – `notation plan --live` looks up the store by name and can preview a new deployment before the store exists. Run [`notation state deploy --live`](../cli/state-deploy.md) to provision the store separately, or run `notation deploy --live` and confirm the prompt.
2. **Pin the origin** – After provisioning, record the verified HTTPS `url` in `SharedState` and commit the URL. Never commit the token.
3. **Upgrade** – App commands connect directly to the pinned URL. Follow the [upgrade instructions](../cli/state-deploy.md#upgrade-the-runtime) before planning with a new release.

Run only one store deployment at a time because store provisioning takes no lock. The store Worker is shared across stages; `destroy --live` deletes tracked app resources, never the store itself.

### A colleague's first plan

Commit the source, package lock and pinned URL. Keep `.notation/` and `.env` out of Git. Give your colleague the original state token through a secret manager. In this example they put it in `NOTATION_STATE_TOKEN` in their own `.env`. They also need cloud credentials for the same account, the app's secret sources and the same `NOTATION_TRACK_KEY` if you use HMAC tracking.

From a fresh checkout, run `notation plan --live --stage dev`. An unchanged app with stable inputs should show the same resources. If it proposes recreating the entire stage, stop and check the app name, stage and pinned URL with the original deployer. Only one person needs to run `state deploy`.

### Connecting to an existing store

To connect to a store managed outside this app, set `url` to its HTTPS origin and configure the token source. The origin cannot include a path, credentials, query, or fragment.

```blood [main.blood]
let store = notation.SharedState {
    url: "https://state.example.com",
    token: .Env("ORDERS_STATE_TOKEN"),
}
```

### State token

Use a nonblank, single-line token for every remote store. Choose the source using `notation.StateToken`:

| Token variant             | Source                                                         |
| :------------------------ | :------------------------------------------------------------- |
| `.Project`                | Credential reference supplied by an external TypeScript config |
| `.Env(name)`              | Existing environment variable                                  |
| `.Dotenv { path, key }`   | Existing key in a local dotenv file                            |
| `.OnePassword(reference)` | Secret in 1Password                                            |
| `.Infisical(StateKey)`    | Secret in Infisical                                            |
| `.Generate(StateSecret)`  | Generated once when creating a new managed store               |

Back up the generated token securely because it grants access to every deployment on that store. For an existing store, restore the original token on every machine and CI runner – Deploy never generates a replacement for an existing store. See [1Password](../providers/1password/sources.md) and [Infisical](../providers/infisical/sources.md) for secret manager setup.

## Local database

When `state` is omitted, live commands store state in `.notation/workflows.db`. Add `.notation/` to `.gitignore`. Keep this database for as long as the deployed resources exist, because other machines cannot update or destroy those resources without it.

Set `NOTATION_DATABASE_PATH` to use a different database file. Both the Blood and TypeScript engines read the same format:

```sh [Terminal]
export NOTATION_DATABASE_PATH="$PWD/.notation/orders-dev.db"
notation plan --stage dev --live
```

## Secret values

State, plans, events and errors have something else in place of most secrets. What that is depends on how you pass the secret:

| Secret | In state |
| :--- | :--- |
| A [credential](./secrets.md), such as one from `notation.env` | A revision or version of the credential |
| Any other value of a sensitive parameter, such as an environment variable of a Lambda function | A salted hash of the value |

Here is the record of a function whose code sets `STAGE` to `"prod"`:

```json
{
  "Environment": {
    "Variables": { "STAGE": { "$sensitive": "scrypt:5d0c3b1f…" } }
  }
}
```

Deploy compares the hashes, so it still finds a changed value. It sends the value from your code to the provider. Both engines write the same hash.

- **Some sensitive values can still be stored as plain text.** This can happen when a secret of one resource is used inside a larger setting of another. Plans and errors can show such a value too. So keep protecting your state, plans and logs as you would protect a secret, and pass passwords and tokens as [credentials](./secrets.md), which this doesn't affect.
- **Someone who reads the state can guess a short value** and check the guess against its hash. Use a credential for a password.
- **Parameters that aren't sensitive are stored as text.** Don't put a secret in a description or a tag.

Sometimes deploy needs a value that is neither in your code nor returned by the provider. It then stops, and the error says what to do.

## Upgrading from v0.45.0

Before v0.46.0, state held sensitive values as text. The first deploy with a newer CLI replaces [most of them](#secret-values) with hashes, without changing a cloud resource.

**Everyone who deploys an app has to upgrade together, CI included.** An older CLI takes each hash for a changed value. It would update or replace the resource, and write the value into the state again.

## Upgrading from v0.40.0

The first deploy or destroy with a newer CLI renames the resource IDs in the state, such as `sqs-queue:orders` to `aws:sqs-queue:orders`. It doesn't change or replace a cloud resource. `plan` and `status` leave the state as it is.

After the rename, v0.40.0 refuses to work with that stage, and you can't go back. Its error names a record called `Notation state v2 (upgrade the CLI)`. The TypeScript CLI also tells you to destroy the stack. **Don't destroy it.** Upgrade the CLI on that machine.

1. Pause CI and stop watchers. Let deploys and destroys finish in every stage that shares the store.
2. [Update the CLI and the project](../cli/overview.md#install) on every machine and CI job.
3. For a shared store, [upgrade the coordinator](../cli/state-deploy.md#upgrade-the-runtime) once. A local database needs no upgrade.
4. Run `notation plan --live --stage <stage>` for each stage. If it asks for `--confirm-target`, check where the resources are and pass the AWS account and region.
5. Run `notation deploy --live --stage <stage>` for each stage.
6. Update your scripts and CI jobs, then start them again. Use the new IDs, pass `--json` where a script reads the output, and pass `--yes` where a job [deletes data](../cli/deploy.md#approving-data-loss) without a person to approve it.

## Stateless deployments

Set `stateless: true` on `notation.App` for bootstrap resources identified directly at the provider:

```blood [main.blood]
let app = notation.App {
    name: "orders-bootstrap",
    default_stage: "prod",
    stateless: true,
}
```

The Blood engine can deploy [Workers and their public routes](../providers/cloudflare/workers.md#stateless-workers), [KV namespaces and raw keys](../providers/cloudflare/kv.md#stateless-kv), files, bundles and [credential writers](./secrets.md) without a store. [Installed stateless drivers](../authoring/resources.md#use-a-stateless-driver) need the TypeScript CLI.

Stateless deployments inspect destinations directly and write no state database:

- **Single writer** – Deploy takes no lock, so run one deploy at a time against the same resources.
- **Limited commands** – `plan`, `destroy`, and `dashboard` reject stateless apps. Removing a resource from code leaves it in place at the provider.
- **Explicit stage naming** – Include `notation.Infra.stage()` in explicit names when stages need separate resources, and give stateless Workers an explicit `identity`.

## Tracked records

Both local and remote stores keep one record per deployed resource or credential source, keyed by its logical ID:

| Category          | Stored data                                                           |
| :---------------- | :-------------------------------------------------------------------- |
| Identity          | Logical ID, resource type, provider package, and group membership     |
| Configuration     | Desired inputs, last applied parameters, and provider outputs, with a hash in place of most [secret values](#secret-values) |
| Dependencies      | Sorted dependency IDs for orphan sweeps and teardown order            |
| Lifecycle status  | Current operation state, pending update metadata, and timestamp       |
| Retired instances | Older instances retained after create-first replacement until deleted |

The persisted provider package lets Deploy load custom resource providers during orphan cleanup even after declarations are removed.

See [Deployment holds](./recovery.md#deployment-holds) for concurrent runs and [Secrets](./secrets.md) for the markers and revisions stored in place of credential values.
