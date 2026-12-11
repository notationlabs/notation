---
"@notation/cloudflare": patch
---

Deploy no longer takes over a Worker that notation didn't create: when a Worker with the name already exists, the create fails with a message saying so, where it used to overwrite the Worker's code.

A Worker's secrets are now kept from one version to the next by inheriting them from the deployed version, and a secret that config no longer sets is gone from the next version without a separate delete. Deleting a Worker that another Worker sends its logs to as a tail consumer now gets the same handling as its other references.

A deploy no longer fails when Cloudflare briefly reports the version it just deployed as not found: the read after a create or an update now tries again, for up to about 20 seconds.

After a create or an update deploys a version, deploy now waits, for up to about 20 seconds, until Cloudflare finds the Worker and lists the version as deployed, so that it records the new version rather than the previous one, and doesn't fail when the list of a new Worker's deployments isn't found yet. A Worker that is gone is still reported as not found when deploy checks for drift.

A Worker's workers.dev URL on an account with no workers.dev subdomain now fails with Cloudflare's own error, where it used to explain how to set one up. Deleting a Worker no longer counts a Worker that uses it as the outbound Worker of a dispatch namespace among the references that stop the delete. When a Durable Object namespace moves to another Worker, deploy no longer skips the namespaces of Workers in dispatch namespaces.
