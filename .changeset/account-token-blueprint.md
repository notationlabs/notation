---
"@notation/cloudflare": patch
---

A new `Name` for an `AccountToken` now renames the token in place, where it used to replace the token, and a token renamed in the dashboard is renamed back on the next deploy.

`AccountToken` refuses to create a token whose `ExpiresOn` has passed, before it calls Cloudflare, which would create the token already expired and unreadable. A policy that maps a resource to an empty map now fails the create with a message saying what to change, where Cloudflare answered with a server error that made the outcome unknown.

When Cloudflare refuses a token call because of the deploy token's permissions, the error now says that `CLOUDFLARE_API_TOKEN` needs Account API Tokens: Edit on the account in `CLOUDFLARE_ACCOUNT_ID`.
