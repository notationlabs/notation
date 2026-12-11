---
"@notation/cloudflare": patch
---

`AccountToken` no longer deletes the account's tokens that have its name. Before each create, and after a create whose outcome was unknown, deploy deleted every token with the generated name, including tokens that another deployment or a person made, since Cloudflare allows two tokens with the same name. Now a create with an unknown outcome fails the deploy with an error that names the token, and the next deploy creates the token again. If the failed create made a token, delete it in the Cloudflare dashboard.
