---
"@notation/cloudflare": patch
---

Fix `notation plan` for a Worker whose code comes from `bundle()`. It failed with `The "path" argument must be of type string` when the bundle's source had changed.
