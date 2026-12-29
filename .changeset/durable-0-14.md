---
"@notation/core": minor
"@notation/cloudflare": minor
"@notation/reconciler": minor
---

**If you use a Cloudflare state store and come from v0.40.0 or earlier, upgrade to v0.41.0 first.** This version can't open a store that v0.40.0 or earlier used last. With v0.41.0, run `notation state deploy`, then `notation plan` for each stage that shares the store. After that, upgrade to this version. If you skipped v0.41.0, the store stops with an error and its data stays as it was. Run `notation state deploy` with v0.41.0 to go on.

Upgrading from v0.41.0 needs no other step than `notation state deploy`. State in a local file isn't affected.
