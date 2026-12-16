---
"@notation/cli": minor
"@notation/core": minor
"@notation/cloudflare": minor
"create-notation": minor
---

**Breaking change:** `notation.config.ts` now requires `state`. To keep using an existing local database, import `sqlite` from `@notation/core/config` and set `state: sqlite()`. Switching to a new store does not migrate deployment history. Notation will treat existing resources as new.

`create-notation` now configures a managed Cloudflare store using `stateStore` from `@notation/cloudflare/services`. On first deploy, `notation deploy` finds or creates the store and offers to commit its verified URL. Run `notation state deploy` to provision the store before deploying the app or to upgrade the store independently. For a separately managed store, set `state: { url, token }` with a credential reference for `token`.
