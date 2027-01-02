---
"@notation/aws": minor
---

Add 10 AWS resources. All are **Untested**, and none has a Blood version.

- Glue: `GlueTable`, `GlueConnection`, `GlueClassifier`, `GlueRegistry`, `GlueSchema` and `GlueResourcePolicy`
- Athena: `AthenaDataCatalog`
- Transfer Family: `TransferFamilyUser`, `TransferFamilySshPublicKey` and `TransferFamilyWebApp`

Deploy refuses to replace them. A password of a Glue connection must come from a credential source or AWS Secrets Manager, and never gets into the state.
