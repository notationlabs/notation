---
"@notation/core": minor
---

Keep only a salted hash of most sensitive values in the state, workflow logs, plans, events and errors, such as the value of a Lambda environment variable. The first deploy replaces these values where the state already has them, without changing a cloud resource. Everyone who deploys an app has to upgrade together, CI included, because an older CLI takes each hash for a changed value.

**You can't go back to an older version after that deploy.** An older CLI doesn't refuse the new state. It would update or replace resources, and write the secret values into the state again.

**Some sensitive values can still be stored as plain text.** This can happen when a secret of one resource is used inside a larger setting of another. It also applies to ECS container definitions: there, use `secrets` with a value from Secrets Manager or Systems Manager. Keep protecting your state, plans and logs as you would protect a secret.

If you passed a secret as a plain value, such as `process.env.STRIPE_KEY`, change that secret after the upgrade. Older workflow logs and copies of the state can still have it. Use a [credential](https://github.com/notationlabs/notation/blob/main/docs/core/secrets.md) for passwords and tokens. See [upgrading from v0.45.0](https://github.com/notationlabs/notation/blob/main/docs/core/state.md#upgrading-from-v0450).

A resource class can protect several parts of a field: `sensitive` also accepts a list of paths, each with an `except` list of keys that stay visible.
