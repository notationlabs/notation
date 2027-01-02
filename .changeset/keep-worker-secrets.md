---
"@notation/cloudflare": patch
---

Deploy now keeps the secrets of a Worker that were never in your code, such as those that you added in the Cloudflare dashboard or with `wrangler secret put`.

**Before, each deploy that updated the Worker deleted these secrets, and the plan didn't show it.** If you add secrets this way, check that each Worker still has them. Cloudflare can't give back the value of a deleted secret, so set each missing one again after you upgrade. Every earlier version can delete them. Stateless Workers aren't affected, because deploy refuses to update one that has a secret which isn't in the code.

Deploy still deletes a secret that you remove from your code.
