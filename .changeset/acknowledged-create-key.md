---
"@notation/reconciler": patch
"@notation/state": patch
---

Fixed deploy creating a resource a second time after it was stopped while it read the new resource. This affected resources whose ID the provider assigns and that deploy cannot look up, such as a Cloudflare `AccountToken`. The first resource stayed in the provider, and state had no record of it.

Deploy now records the ID as soon as the provider returns it, before it reads the resource. The next deploy finishes the read, and destroy deletes the resource by its ID. Every create of a resource that deploy can read makes one more write to the local state store. If deploy stops after the provider made the resource and before the ID is recorded, it still cannot find that resource.
