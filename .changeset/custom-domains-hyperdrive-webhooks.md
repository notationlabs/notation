---
"@notation/cloudflare": minor
---

Add `workersRouting.WorkersCustomDomain` to `@notation/cloudflare/resources`, which serves a host name with a Worker. Cloudflare adds the DNS record and the certificate. Deploy changes the Worker and the flags in place, and never takes over a host name that is already in use. The API token needs the Workers Scripts Write permission.

Add `notifications.NotificationsWebhook`, which manages a URL that Cloudflare sends alerts to. Deploy changes the name and the headers in place, and outputs the `WebhookId`. It refuses to replace a webhook, because that would delete the ID that notification policies use. The API token needs the Notifications Write permission.

Also add `hyperdrive.HyperdriveConfig`, which manages how Workers reach a Postgres or MySQL database through Hyperdrive. It is Untested, so Notation refuses to replace it.
