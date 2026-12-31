---
"@notation/aws": patch
---

Bring `LambdaIamRole`, `LambdaRolePolicy` and `LambdaRolePolicyAttachment` up to date with their blueprints:

- Removing `Path: "/"` from the config of a `LambdaIamRole` no longer replaces the role.
- A path, description, session duration or permissions boundary that IAM refuses now fails before deploy sends it to IAM. So does a policy name or a policy document that IAM refuses, such as one with a `Principal`, a `Sid` with a hyphen, or more than 10,240 characters.
