---
"@notation/aws": minor
---

Add IAM policies, groups and identity providers. Import `iam` from `@notation/aws/resources`, and use `iam.IAMPolicy`, `iam.IAMPolicyVersion`, `iam.IAMGroup`, `iam.IAMGroupPolicy`, `iam.IAMInstanceProfile`, `iam.IAMOpenIdConnectProvider` and `iam.IAMSamlProvider`. The policy version and the two identity providers are **Untested**. They only follow AWS's documentation, and deploy refuses to replace them. None of them has a Blood version.
