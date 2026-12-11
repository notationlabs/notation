---
"@notation/aws": patch
---

`LambdaRolePolicyAttachment` reads its attachment through `ListAttachedRolePolicies`, so deploy attaches a managed policy again when it was detached outside notation. Deploy now needs `iam:ListAttachedRolePolicies` on the role.
