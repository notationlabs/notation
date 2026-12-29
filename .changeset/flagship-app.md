---
"@notation/cloudflare": minor
---

Add `flagship.FlagshipApp` to `@notation/cloudflare/resources`, which manages a Cloudflare Flagship app, a container of feature flags. A new name renames the app in place. Deploy refuses to replace an app, because that would delete its flags. The API token needs the Flagship Write permission.
