# notation plan

`notation plan` compares your code with what is deployed, and shows what `notation deploy` would create, update, replace and delete. It doesn't change anything.

Without `--live`, the command compares your declarations with the local preview in `.notation/fake`. Use `--live` to check the provider accounts, compare with the configured state store and detect changes in the cloud.

## Usage

Preview the changes to a stage:

```sh [Terminal]
notation plan --stage prod --live
```

Here, the code of an orders app has a new queue, a longer timeout for the queue `orders`, and no longer has the queue `refunds`:

```text [Terminal]
Planning orders:prod
AWS 123456789012, eu-west-1

+ aws:sqs-queue:invoices
~ aws:sqs-queue:orders
  ························
  - VisibilityTimeout: 30
  + VisibilityTimeout: 60
  ························

With data loss:

- aws:sqs-queue:refunds  and its messages

Plan for orders:prod
  + 1 to create
  ~ 1 to update
  - 1 to delete
  · 6 unchanged
```

The first lines name the stage and the account that Notation is logged in to. Each row after that is a resource that would change:

| Symbol | Meaning |
| :--- | :--- |
| `+` | Deploy creates the resource |
| `~` | Deploy updates the resource |
| `±` | Deploy replaces the resource with a new copy |
| `-` | Deploy deletes the resource |
| `!` | Deploy leaves the resource in place, because Notation can't load its class |

Changes that delete data come last, under `With data loss:`.

A resource ID starts with the provider and the product, so you can tell the resources of different providers apart. In `aws:sqs-queue:orders`, `orders` is the name in your code.

## Options

| Flag | Purpose |
| :--- | :--- |
| `--stage <stage>` | Uses a specific stage instead of `default_stage` |
| `--config <path>` | Selects `package.blood` or a TypeScript config |
| `--engine <name>` | Runs the `blood` engine by default. Use `typescript` with `--live` to delegate to `@notation/cli` |
| `--live` | Uses the configured state store instead of the local preview |
| `--json` | Prints one JSON event on each line |
| `--pretty` | Indents each event with `--json`. On its own, leaves text output unchanged |
| `--replace <id>[@<hash>]` | Previews replacing a resource whose code hasn't changed |
| `--override-loss-protection <id>` | Allows a replace that the resource's class refuses |
| `--credential <id>.<credential>[@<hash>]=<var>` | Previews passing a credential from the environment variable `<var>` |
| `--confirm-target <account>/<region>` | Confirms where AWS resources are when the state doesn't say it (see [Account and region of a stage](../providers/aws/overview.md#account-and-region-of-a-stage)) |

[CLI Flags](../reference/cli-flags.md) has the exact syntax of `--replace`, `--override-loss-protection` and `--credential`.

With the Blood engine, `plan` reads up to ten resources at a time, and lists the results in dependency order.

## Before the first deploy

You can run `plan` before the [state store](../core/state.md#remote-state-managed-cloudflare-store) exists. Every resource is then new:

```text [Terminal]
Planning orders:prod
AWS 123456789012, eu-west-1

The state store orders-state doesn't exist yet.
Deploy will create it.

+ aws:sqs-queue:orders
```

`plan` never creates the store. If it can't find out whether the store exists, for example because the network is down, it stops with an error.

`plan` doesn't work with `stateless: true`.

## Reading a change

The lines below a row show each field that changes, with its old value after `-` and its new value after `+`.

**Values that aren't known yet.** Some values only exist after deploy, such as the URL of a queue that doesn't exist yet:

```text [Terminal]
~ aws:lambda:create-order
  ·····························································
  + Environment.Variables.ORDER_QUEUE_URL: (known after deploy)
  ·····························································
```

**After an interrupted delete.** A resource can still have a record even though the provider deleted it (see [Interrupted deletes](../core/recovery.md#interrupted-deletes)). `plan` shows its ID from the provider and its other computed outputs as not known yet to the resources that use them. A replace of one of those resources can therefore be uncertain until deploy checks the resource.

**After a deploy that stopped partway.** If a deploy stopped before it could read back a change, the outputs that depend on that read are not known until [deploy](./deploy.md) reads them.

**Secrets.** Notation shows that a secret changes, but not its value:

```text [Terminal]
~ cloudflare:worker:orders
  ······································
  SecretBindings.API_KEY: secret changed
  ······································
```

**Drift.** A resource drifts when someone changes it outside Notation. `plan` reads each resource from the provider to find this out, and deploy sets the value back to the one in your code:

```text [Terminal]
~ aws:sqs-queue:orders
  ········································
  Drift: changed outside Notation
  ········································
  - VisibilityTimeout: 5  # in AWS
  + VisibilityTimeout: 60  # in your code
  ········································
```

If the resource was deleted outside Notation, its row is `+` with `deleted outside Notation`.

## Reading a replace

Some fields can't change on an existing resource, so deploy has to replace the resource. The field that causes the replace says `forces replacement`, and the last line says what happens to the old copy:

```text [Terminal]
With data loss:

± aws:sqs-queue:invoices
  ······························································
  - FifoQueue: false
  + FifoQueue: true  # forces replacement
  ······························································
  Creates a new queue, then deletes the old one and its messages
  ······························································
```

Other resources need the old copy to be deleted before the new one is created, for example because both would have the same name. The last line then says so, and the resource doesn't exist for a short time while you deploy.

A value that isn't known yet `may force replacement`. Deploy replaces the resource only if the value turns out to be different.

A replace can affect other resources. They can have these notes:

| Note | Meaning |
| :--- | :--- |
| `Deleted first, because <id> is replaced` | The provider doesn't delete `<id>` while this resource uses it, so deploy replaces both |
| `Only replaced if <id> is replaced` | The same, but it depends on a value that isn't known yet |
| `Not usable from <id> until deploy has updated them` | `<id>` refers to the old copy until deploy reaches it |
| `left by a replace at <time>` | An old copy that an earlier deploy hasn't deleted yet |

For a replace that is certain, `plan` can load [credential values](../core/secrets.md#credentials-for-replacements) even if the revision hasn't changed. This includes the credentials of the resources that deploy has to create again. A replace that only may happen doesn't load them.

## Replacing a resource yourself

Pass `--replace` to preview a new copy of a resource whose code hasn't changed:

```sh [Terminal]
notation plan --stage prod --live --replace aws:sqs-queue:orders
```

`plan` then prints the deploy command to run. The command has a hash of the copy that you saw in the plan, so deploy can't replace a different copy by mistake:

```text [Terminal]
To deploy this plan, run:
  notation deploy --stage prod --live --replace aws:sqs-queue:orders@3c1f9a02
```

Some classes refuse a change that loses data. Add `--override-loss-protection <id>` to allow it for a resource that you replace.

`--replace` doesn't work for a resource that isn't in both your code and the state, for one whose create didn't finish, or for a credential source.

## Credentials that Notation can't get again

Notation doesn't save secrets in state. If a new resource needs a credential that the provider only shows once, `plan` stops with an error that explains your options. Pass the credential in an environment variable to preview the plan. The variable doesn't have to be set yet:

```sh [Terminal]
notation plan --stage prod --live --credential webhook-app.signingSecret=WEBHOOK_APP_SIGNING_SECRET
```

## Creates that didn't finish

If an earlier deploy stopped while it created a resource, the resource may or may not exist. The next deploy looks for it and continues:

```text [Terminal]
+ aws:sqs-queue:orders  continues a create that didn't finish
```

## Dependency cycles

Two resources can need each other. Deploy creates one of them without its links, and adds the links after the other exists:

```text [Terminal]
+ aws:lambda:create-order  created without its links to aws:sqs-queue:orders, and then updated with them
```

If that isn't possible for any resource in the cycle, `plan` stops with an error that names the cycle.

## JSON output

With `--json`, `plan` prints a `plan.resource` event for each resource, including the ones that don't change, and then `plan.finished`:

```json [stdout (NDJSON)]
{"version":1,"event":"plan.resource","id":"aws:sqs-queue:orders","type":"aws/sqs/Queue","decision":"update","changes":[{"field":"VisibilityTimeout","before":30,"after":60,"beforeFrom":"state"}],"dependsOn":[]}
{"version":1,"event":"plan.finished","status":"ok","createdAt":"2026-12-01T12:00:00.000Z","counts":{"update":1}}
```

If `plan` fails, the last event is still `plan.finished`, with `"status": "failed"` and the error. If the state store doesn't exist yet, the event has its name in `missingStore`. [Plan Schema](../reference/plan-schema.md) describes every field.

List the resources that change:

```sh [Terminal]
notation plan --stage prod --live --json | jq -r 'select(.event == "plan.resource" and .decision != "noop") | "\(.decision) \(.id)"'
```

## Exit codes

`plan` exits with `0` when it succeeds, also if there are changes to deploy. It exits with `2` for any error, because `plan` never changes anything. See [Exit codes](./overview.md#exit-codes).
