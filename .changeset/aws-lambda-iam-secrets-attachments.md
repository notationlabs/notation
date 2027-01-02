---
"@notation/aws": minor
---

Add ten resources. All are **Untested**, and none has a Blood version. They only follow AWS's documentation, and deploy refuses to replace them.

- `lambda` in `@notation/aws/resources`: `LambdaFunctionEventInvokeConfig`, `LambdaProvisionedConcurrencyConfig`, `LambdaResourcePolicy` and `LambdaLayerVersionPermission`
- `iam` in `@notation/aws/resources`: `IAMUserPolicyAttachment`, `IAMGroupPolicyAttachment`, `IAMGroupMembership` and `IAMServiceLinkedRole`
- `@notation/aws/resources/secrets-manager`: `SecretsManagerSecretVersion` and `SecretsManagerRotation`

Deploy refuses a policy, a value, a rotation or an attachment that already exists. `SecretsManagerSecretVersion` takes only a credential, and never replaces a value that a rotation or another tool wrote. `SecretsManagerRotation` sets the schedule without rotating the secret at once.
