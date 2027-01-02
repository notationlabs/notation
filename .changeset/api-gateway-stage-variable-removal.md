---
"@notation/aws": patch
---

Removing a variable from `StageVariables` of an API Gateway `Stage` no longer fails if API Gateway doesn't find the variable yet, just after the stage was created or changed. Deploy now waits and tries again.
