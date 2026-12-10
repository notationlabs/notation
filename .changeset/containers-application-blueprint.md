---
"@notation/cloudflare": patch
---

A container application's create waits out Cloudflare's short refusal (1606) after its Worker's upload, and fails with a clear message when the name is taken or the namespace already has an application.

`MaxInstances` now accepts 0. A region list of only ME, OC and AFR is no longer refused. `instance_type`, `network`, `regions` and `jurisdiction` now accept only the values Cloudflare takes, and `vcpu` must be at least 1. A registry's `Kind` no longer accepts `default`, which Cloudflare refuses on create.

`$durableObject`'s container `instanceType` is now typed with the instance types Cloudflare accepts, in place of any string.

A change to a container application's `Configuration` now waits for its rollout to finish, so the deploy ends with the new configuration in place. It fails, naming the application and the rollout and giving the reason Cloudflare reports for the rollout's unfinished step, when the rollout hasn't finished after 10 minutes, such as when the new instances never become healthy.

A container application's create no longer waits when Cloudflare lists no Durable Object namespace for its class, or when Cloudflare refuses the namespace as not container-enabled (1607). It fails straight away, naming the class and the Worker when the namespace is missing.

A container application's create no longer skips Durable Object namespaces marked with `dispatch_namespace` when it looks up the namespace of its class, as no evidence shows Cloudflare marks them that way.
