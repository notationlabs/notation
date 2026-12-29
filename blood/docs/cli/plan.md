# notation plan

Notation Deploy provides `notation plan` to compile your project and preview every create, update, replace, delete, and credential change without modifying cloud infrastructure or state.

## Usage

Pass `--live` to evaluate your project against the real stage state and provider `read` calls:

```sh [Terminal]
notation plan --live
notation plan --stage prod --live
```

A live plan compiles the artifacts, evaluates the graph and checks credential revisions. It checks unchanged resources for drift when the provider supports reads. If a previous deploy stopped before it could read back a change, outputs that depend on that read remain unknown until [deploy](./deploy.md) completes it.

The Blood engine reads up to ten independent steps at a time for both Blood and TypeScript apps. Results appear in dependency order. The deploy concurrency flag does not apply to plan.

When using a [managed shared state store](../core/state.md#managed-cloudflare-store), `plan --live` requires the store URL to be pinned in `main.blood`. Run [`notation state deploy --live`](./state-deploy.md) before planning a new app. `plan` rejects `stateless: true`.

Without `--live`, Blood apps preview against local records in `.notation/fake/<app>--<stage>.json` with no cloud calls. Plans that include credential sources or installed provider classes require `--live`.

## Options

`notation plan` accepts project, engine, output, and override flags. See [CLI flags](../reference/cli-flags.md) for syntax details.

| Flag | Purpose |
| :--- | :--- |
| `--config <path>` | Selects `package.blood` or a TypeScript config file |
| `--stage <stage>` | Targets a specific stage instead of `default_stage` |
| `--live` | Reads real stage state, live drift, and credential sources |
| `--engine blood` | Uses the native Blood reconciler |
| `--engine typescript` | Delegates the live plan to `@notation/cli` |
| `--json` | Emits a single `Plan` JSON object on `stdout` |
| `--pretty` | Forces readable terminal lines |
| `--replace <id>` | Previews replacing a recorded resource with unchanged parameters |
| `--override-loss-protection <id>` | Allows data loss for an explicitly requested replacement |
| `--credential <id>.<name>=<var>` | Previews supplying a non-rotatable credential from `<var>` |
| `--confirm-target <account>/<region>` | Confirms where AWS resources are when the state doesn't say it (see [Account and region of a stage](../providers/aws/overview.md#account-and-region-of-a-stage)) |

Unlike `deploy`, `@<hash>` is optional on `--replace` and `--credential` during `plan`. Value flags accept either a space or `=` separator.

## Output formats

By default, `plan` prints human-readable lines in interactive terminals and CI, and switches to JSON on non-TTY pipes outside CI. In `--json` mode, banners and warnings redirect to `stderr`, leaving a single `Plan` JSON object on `stdout`.

Compare the same plan where `sqs-queue:orders` is created and `lambda:create-order` is updated to receive its URL:

::code-group

```text [pretty]
Planning orders-app:prod

+ create aws/sqs/Queue sqs-queue:orders
~ update aws/lambda/LambdaFunction lambda:create-order

Plan: 1 to create, 1 to update, 0 to replace, 0 to recreate, 0 to delete, 0 unchanged.
```

```json [--json]
{
  "createdAt": "2026-12-27T12:00:00.000Z",
  "nodes": [
    {
      "id": "sqs-queue:orders",
      "type": "aws/sqs/Queue",
      "decision": "create",
      "params": { "QueueName": { "$unknown": "after-apply" }, "VisibilityTimeout": 30 },
      "dependsOn": []
    },
    {
      "id": "lambda:create-order",
      "type": "aws/lambda/LambdaFunction",
      "decision": "update",
      "instanceHash": "9e04b7d1",
      "diff": {
        "added": { "Environment": { "Variables": { "ORDER_QUEUE_URL": { "$unknown": "after-apply" } } } },
        "deleted": {},
        "updated": {}
      },
      "params": { "FunctionName": "orders-app--prod--create-order-a1b2c3d4" },
      "dependsOn": ["sqs-queue:orders"]
    }
  ]
}
```

::

To pipe the JSON cleanly to tools like `jq`, invoke the native binary directly from `app/` so package manager output does not appear on `stdout`:

```sh [Terminal]
notation plan --stage prod --live --json | jq '.nodes[] | { id, decision }'
```

See [Plan schema](../reference/plan-schema.md) for every field in the JSON output.

In TypeScript apps, the provider can distinguish an explicit `undefined` property from an absent property. JSON omits both. Undefined array entries appear as `null`, and literal objects keep their `$type` fields.

## Reading plan output

Pretty output prefixes each changed resource with a symbol and omits unchanged `noop` nodes without pending credential rotations:

| Symbol | Meaning |
| :--- | :--- |
| `+` | Creates a missing resource |
| `~` | Updates a resource, applies drift updates, or rotates or passes credentials |
| `+/-` | Replaces a resource create-first |
| `-/+` | Replaces a resource delete-first |
| `±` | Recreates a resource missing from the provider |
| `-` | Deletes an orphan or retired instance |
| `!` | Leaves an orphan in place because a provider class is missing |

When an unchanged resource will mint or receive credentials, `plan` prints `~ rotate` or `~ pass`. The final line summarizes counts across all decisions: `Plan: X to create, Y to update, Z to replace, W to recreate, V to delete, U unchanged.` When orphans are left in place, it includes `K to leave in place`.

## Unknown post-apply values

After an [interrupted delete](../core/recovery.md#interrupted-deletes), a resource can still have a record even though the provider deleted it. Plan treats its provider-assigned ID and computed outputs as unknown for direct readers. A dependent replacement can therefore be conditional. References to the previous state also stay unknown until deploy checks the resource.

Values determined only during `notation deploy` – such as generated physical names, outputs of uncreated or replaced dependencies, and rotated credentials – appear as `{ "$unknown": "after-apply" }` in JSON output.

When a replacement-forcing field is unknown before apply, pretty output notes that replacement is conditional:

```text [pretty]
-/+ replace aws/eventBridge/rule eventbridge-pattern-rule:orders (delete, then create)
    EventBusName unknown, may force replacement
```

When drift touches a replacement-forcing field while other inputs are still unknown, `plan` prints `changed outside Notation, may force replacement`. Deploy then replaces the resource only if the resolved values match what was previously deployed.

## Replacement previews

For a definite replacement, plan can load [credential values](../core/secrets.md#credentials-for-replacements) even if the revision has not changed. This includes credentials for dependents that must be recreated. A possible replacement alone does not trigger that check.

`plan` labels each replacement as `create, then delete` (`+/-`) or `delete, then create` (`-/+`). It also lists retired instances from earlier replacements (`delete-retired`), cascaded dependent replacements, and broken dependent warnings:

```text [pretty]
- delete-retired aws/eventBridge/EventBus eventbridge-bus:orders
    retired at 2026-12-20T00:00:00.000Z, deleted before the resource is replaced
-/+ replace aws/eventBridge/EventBus eventbridge-bus:orders (delete, then create)
    Name forces replacement
-/+ replace aws/eventBridge/rule eventbridge-pattern-rule:orders (delete, then create)
    deleted before eventbridge-bus:orders is replaced
```

If a cascading replacement depends on a conditional replacement, `plan` prints `deleted if <id> is replaced` instead of `before`.

## Dependency cycles

When resources form a dependency cycle, `plan` marks placeholder members created first without cross-cycle contributions:

```text [pretty]
+ create aws/lambda/LambdaFunction lambda:create-order
    created first without the contributions that refer to order-events
```

If no cycle member can act as a placeholder, `plan` fails with exit code `1`.

## Forced replacements

Pass `--replace <id>` to preview replacing a recorded resource whose parameters are unchanged. Add `--override-loss-protection <id>` if the resource is protected:

```sh [Terminal]
notation plan --stage prod --live --replace uploads --override-loss-protection uploads
```

Whenever `--replace` or `--credential` is passed, `plan` prints a ready-to-run `notation deploy` command with resolved 8-character `@<instanceHash>` values:

```text [pretty]
+/- replace cloudflare/vectorize/VectorizeIndex uploads (create, then delete)
    replaced by --replace

Plan: 0 to create, 0 to update, 1 to replace, 0 to recreate, 0 to delete, 0 unchanged.

To deploy this plan:
  notation deploy --stage prod --live --replace uploads@7b1e52c0 --override-loss-protection uploads
```

`plan` preserves `--config`, `--live`, and `--engine typescript` in the printed command. It rejects `--replace` when the resource is missing from state, removed from code, a credential source, or has an unfinished create.

## Manual credentials

When a consumer needs a non-rotatable credential, pass `--live --credential <id>.<name>=<VARIABLE>` to preview downstream changes before exporting the secret:

```sh [Terminal]
notation plan --stage prod --live --credential webhook-app.signingSecret=WEBHOOK_APP_SIGNING_SECRET
```

During `plan`, `@<hash>` is optional and the environment variable does not need to be set. The printed follow-up `deploy` command includes the resolved `@<instanceHash>`.

## Unfinished creates

If a previous deploy stopped mid-create, `plan` skips drift detection, preserves any generated physical name, and flags the resource for recovery:

```text [pretty]
+ create aws/sqs/Queue sqs-queue:orders
    recovers a create that an earlier deploy did not finish
```

When a replacement-forcing field may have changed since the interrupted create, `plan` notes that Deploy replaces a recovered instance only if those fields differ from what Deploy finds.

## Exit codes

A successful plan exits with code `0` even when it shows pending changes. See [CLI exit codes](../reference/cli-flags.md#exit-codes).
