---
"@notation/cli": minor
"@notation/core": minor
"@notation/cloudflare": minor
---

**Upgrade shared state before planning.** Pause CI and watchers and let deploys and destroys finish across all stages that share the Worker. Update the CLI and Notation packages together on every machine. Keep the account, Worker, Durable Object namespace, URL and original token. The token must be a single nonblank line. SQLite needs no upgrade.

Run `notation state deploy` once with the updated TypeScript CLI. For an external store, update the Worker in place with `@notation/cloudflare/coordinator` (default handler, `State` and the `StateEnv` type). Check `notation plan` for each stage before restarting jobs.

The coordinator checks lock ownership on each resource write. New clients refuse the v0.40.0 coordinator. The old TypeScript CLI can still write without the new provider checks and can downgrade the Worker.

Changing stores does not move records. If only the local database on this machine has records for the stage, plan, deploy, watch and destroy stop. Keep using that database to keep the resources. If both stores have records, the CLI warns and uses only shared state.
