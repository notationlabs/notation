---
"@notation/cli": minor
"@notation/core": minor
"@notation/cloudflare": minor
---

**Upgrade shared state before the first plan.** The Cloudflare coordinator now checks the deployment lock in the same transaction as each resource write. The new clients refuse the v0.40.0 coordinator. Local SQLite needs no upgrade.

Pause CI and watchers and let deployments finish across all stages that share the Worker. Update the CLI and the app’s Notation packages together on every machine. Keep the same account, Worker, Durable Object namespace, URL and token. The token must be a single nonblank line.

Run `notation state deploy` once with the updated TypeScript CLI. For a store you manage yourself, update the Worker in place with `@notation/cloudflare/coordinator`, which exports the default handler, `State` and the `StateEnv` type. Then check `notation plan` before restarting jobs.

The old TypeScript CLI can still write without checking the lock before provider requests. Its `state deploy` can downgrade the Worker for everyone.
