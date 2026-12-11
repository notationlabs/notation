---
"@notation/aws": patch
---

`LambdaIamRole` removes a permissions boundary that was added to the role outside notation, when config sets none. It also clears the role's description when config no longer sets one, or when one was added outside notation. IAM can't remove a description, so deploy sets it to `""`.

`LambdaIamRole` also sets `MaxSessionDuration` back to 3600, IAM's default, when config no longer sets it.
