---
"@notation/aws": minor
---

Add databases and their settings to `@notation/aws/resources/rds`:

- `RDSDBInstance` and `RDSDBCluster` manage MySQL, PostgreSQL and Aurora databases. The master password never gets into the state, and RDS can keep it in Secrets Manager. Deploy refuses to replace a database, and deletes one only with a final snapshot or an explicit `SkipFinalSnapshot`.
- `RDSDBParameterGroup` and `RDSDBClusterParameterGroup` manage settings of the engine.
- `RDSOptionGroup` manages optional features, such as the audit log of MySQL.

`RDSDBInstance` and `RDSDBCluster` are **Untested**. They only follow AWS's documentation. These classes have no Blood version.
