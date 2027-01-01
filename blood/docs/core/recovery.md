# Recovery

After an interruption, keep the [same store](./state.md), app and stage. Check any create whose outcome is uncertain before retrying. Both engines plan the next run from the saved resource records.

Use [`notation status --live`](../cli/status.md) to see unfinished work. A retry that deletes data needs approval for the remaining list, which can differ from the first list.

## Re-running an interrupted run

Re-run the same command for the same stage after fixing any underlying error:

```sh [Terminal]
notation deploy --stage prod --live
```

Because both the Blood and TypeScript engines share the same state record format, you can retry an interrupted run with `--engine blood` or `--engine typescript`.

| What the old run left | What the next run does                                                                              |
| :-------------------- | :-------------------------------------------------------------------------------------------------- |
| Finished resources    | Reads their state records and skips them when they match the code                                   |
| An unfinished create  | Checks the saved key or uses provider lookup when available                                         |
| An unfinished update  | Treats sent fields and both old and new dependencies as uncertain until confirmed                   |
| An interrupted delete | Checks whether the instance still exists before reusing its outputs, if the provider supports reads |
| Credentials           | Reloads external sources and rotates rotatable tokens if a consumer needs them                      |
| The deployment hold   | Acquires it after the old run clears it or after its 60-second lease expires                        |

## Unfinished creates

Before sending a create request, Deploy saves a `creating` record with the resource's parameters and any generated physical name. If the process stops before recording the provider's response, the next run starts from that record:

1. `plan --live` flags the unfinished create as recoverable for inspection.
2. `deploy --live` checks whether the resource already exists. If found, it takes over the live resource into state and reconciles any remaining differences; otherwise, it creates the resource.

How Deploy searches depends on where the resource's key comes from:

| Key origin                       | Recovery behavior                                      |
| :------------------------------- | :----------------------------------------------------- |
| Parameter such as a name         | Reads the resource directly at that key                |
| Provider-assigned with lookup    | Calls the provider lookup using unique declared fields |
| Provider-assigned without lookup | Warns and creates the resource again                   |

If a create now fails because a name or route is taken, inspect the account and the saved record. **A matching name alone does not prove ownership.** Only remove a duplicate after verifying that the interrupted run created it and that no deployment uses it.

Types assigned a provider key with no lookup – such as `AccountToken`, `AccessPolicy`, `AiGatewayPolicy`, `AiGatewayDataset`, and `LambdaIntegration` – can leave an untracked duplicate if the earlier create succeeded before disconnecting. Deploy prints a warning when it creates the resource again. Check the provider console and delete any duplicate that state does not reference.

A `Tunnel`, `TunnelVirtualNetwork`, `TunnelRoute`, `TunnelHostnameRoute` or `RulesList` has no lookup either, but Cloudflare refuses a second one with the same name, address range or hostname. The new create then fails, and you follow the check above.

If the provider confirms a create but returns no ID, and the type has no lookup, `plan` and `deploy` stop instead of creating a second resource. Delete the resource in the provider console, then run `plan --live --replace <id>` and the `deploy` command that it prints. `destroy` only removes such a resource from state, because Deploy can't delete it without its ID.

## Unfinished updates

When an update begins, Deploy records the fields being sent and the dependencies the new settings may reference. Until the update and its follow-up read finish, deletions respect both the old and new dependency sets.

The next deploy finishes any missing read or reapplies fields whose remote state is uncertain. If a consumer needs a one-time credential from that write, Deploy rotates the issuing resource or asks for a replacement value.

## Interrupted deletes

A provider can delete an instance before Notation saves the result. **If you still want to remove it**, rerun the destroy or deploy with the declaration still removed. Use the same app, stage and store.

**If you still declare it**, deploy checks the saved key when the provider supports reads, even with drift detection off. If the instance is gone, deploy creates it again. This can change its ID and cannot recover deleted data.

A direct reference can use the new instance's outputs. A reference to the previous state (`~state`) sees no value for the missing instance during that deploy. If the read fails, Notation blocks the affected readers. Fix the read error and retry.

## Retired instances

An interrupted create-first replacement can leave an older instance still tracked in state. `plan --live` lists it as `delete-retired`, and the next `deploy --live` retries deleting it after all dependents point to the new instance.

If the provider refuses to delete a retired instance, check whether a resource inside or outside your app still references it. Deploy keeps every remaining refusal in state so later runs retry automatically.

Running `destroy --live` can delete the current instance even when a retired instance cannot yet be removed. In that case, Deploy promotes the oldest surviving retired instance to current and marks its updatable fields for reconciliation so a later deploy or destroy can finish cleaning it up.

## Deployment holds

Before changing any resource, each stateful live `deploy` and `destroy` acquires an exclusive hold on `<app>:<stage>`. The hold uses a 60-second lease renewed every 15 seconds while the command runs:

- **Completed or failed run** – Clears the hold immediately.
- **Ctrl-C** – Starts no new changes, waits for the cloud calls that are running, records their results, and clears the hold. A re-run can start right away. Press Ctrl-C again after a second to exit without waiting; the lease then expires within 60 seconds.
- **Hard crash** – Stops renewing, so the lease expires within 60 seconds.

On both SQLite and shared state, the Blood engine reports a busy lock immediately. Retry after the active run finishes or the lease expires. With `--engine typescript`, the command waits. Keep the database intact. Deleting it to clear a lock also deletes the records needed for recovery.

If another run takes the lock, the old run stops at its next lock check. The store rejects late record writes. A provider can still finish a request it already received. Check the resource and run the command again.

## Forced replacements

Use `--replace <id>@<hash>` to force replacement of an unchanged resource, adding `--override-loss-protection <id>` if the resource is protected. The 8-character lowercase hex instance hash prevents a command from targeting a different instance.

Run [`notation plan`](../cli/plan.md) without `@<hash>` first to print the ready-to-run `deploy` command with the resolved hash:

::code-group

```sh [AWS]
notation plan --stage prod --live --replace aws:sqs-queue:orders
notation deploy --stage prod --live --replace aws:sqs-queue:orders@3a7f9c12
```

```sh [Cloudflare (protected resource)]
notation plan --stage prod --live --replace cloudflare:kv-namespace:orders-kv
notation deploy --stage prod --live --replace cloudflare:kv-namespace:orders-kv@8e4d1b20 --override-loss-protection cloudflare:kv-namespace:orders-kv
```

::

## Manual credentials

When a non-rotatable minted credential is required by a consumer in a new deploy process, `plan --live` and `deploy --live` fail pre-flight validation and print ready-to-run recovery commands.

Supply a replacement value via an environment variable using `--credential <id>.<name>=<ENV_VAR>` with `plan`, then export the secret and apply with the resolved `@<hash>`:

::code-group

```sh [Preview with plan]
notation plan --stage prod --live --credential webhook-key.secret=WEBHOOK_KEY_SECRET
```

```sh [Apply with deploy]
export WEBHOOK_KEY_SECRET="whsec_newly_issued_value"
notation deploy --stage prod --live --credential webhook-key.secret@7b1e52c0=WEBHOOK_KEY_SECRET
```

::

You can also pass `--replace <id>@<hash>` on the credential-minting resource instead of `--credential` to re-mint a fresh secret and update consumers. You cannot pass `--credential` and `--replace` for the same resource in one deploy.
