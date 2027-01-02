---
"@notation/aws": minor
---

Add seven AWS resources:

- `IAMUser`, `IAMUserPolicy`, `IAMRolePolicy` and `IAMAccessKey` in `iam` of `@notation/aws/resources`. The secret of an access key is a credential, which state never stores. Store it with another resource in the deploy that creates the key.
- `LambdaVersion` and `LambdaLayerVersion` in `lambda` of `@notation/aws/resources`.
- `SecretsManagerResourcePolicy` in `@notation/aws/resources/secrets-manager`.

`IAMAccessKey` and `SecretsManagerResourcePolicy` are **Untested**. They only follow AWS's documentation, and deploy refuses to replace them. None of the seven has a Blood version.
