---
"@notation/reconciler": patch
"@notation/cli": patch
---

Fixed a deploy that was interrupted in its cleanup, and then delivered again, reporting success while an old instance of a resource still had a revoked credential. The second delivery rotates the credential again and can replace the resource again. It now also deletes the instance that this leaves, where it skipped it or failed with a version conflict before.
