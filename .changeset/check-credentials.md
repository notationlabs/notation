---
"@notation/core": minor
"@notation/aws": minor
"@notation/cloudflare": minor
"@notation/cli": minor
---

`plan`, `deploy` and `destroy` check the login of each provider that the app uses, before they create or change anything. They print the account and the region, or the command that fixes the login. Deploy loads the app before it creates a state store, so a missing login no longer leaves a new store behind.
