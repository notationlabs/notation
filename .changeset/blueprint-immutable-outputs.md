---
"@notation/aws": minor
"@notation/cloudflare": minor
---

These outputs are now immutable, following the blueprints that prove that no update changes them: `Api.ApiEndpoint`, `SecretsStoreSecret.SecretId`, and `R2PublicAccess.Domain` and `Url`. `~state` can read them, and plan no longer shows a possible replace of a resource that reads one of them while the resource that has it is updated.
