---
"@notation/aws": minor
---

Add databases and their settings to three optional AWS services:

- `NeptuneDBCluster`, `NeptuneDBInstance`, `NeptuneDBClusterParameterGroup` and `NeptuneDBParameterGroup` in `@notation/aws/resources/neptune`.
- `RedshiftServerlessNamespace` and `RedshiftServerlessWorkgroup` in `@notation/aws/resources/redshift-serverless`. The administrator's password never gets into the state, and Redshift can keep it in Secrets Manager.
- `DocDBClusterParameterGroup` in `@notation/aws/resources/docdb`.

A Neptune cluster and a Redshift Serverless namespace are only deleted with a final snapshot or an explicit `SkipFinalSnapshot`.

They are **Untested**. They only follow AWS's documentation, and deploy refuses to replace them. None of them has a Blood version.
