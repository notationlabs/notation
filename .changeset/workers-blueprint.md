---
"@notation/cloudflare": patch
---

Deploy no longer takes over a Worker that notation didn't create: when a Worker with the name already exists, the create fails with a message saying so, where it used to overwrite the Worker's code.

A Worker's secrets are now kept from one version to the next by inheriting them from the deployed version, and a secret that config no longer sets is gone from the next version without a separate delete. Deleting a Worker that another Worker sends its logs to as a tail consumer now gets the same handling as its other references.

A deploy no longer fails when Cloudflare briefly reports the version it just deployed as not found: the read after a create or an update now tries again, for up to about a minute.
