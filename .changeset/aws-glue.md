---
"@notation/aws": minor
---

Add AWS Glue as an optional service. Install `@notation/blueprints-aws-glue` and import its 21 classes from `@notation/aws/resources/glue`:

- Data Catalog: `GlueDatabase`, `GluePartition`, `GluePartitionIndex`, `GlueUserDefinedFunction`, `GlueTableOptimizer` and `GlueColumnStatisticsTaskSettings`
- Jobs: `GlueCrawler`, `GlueJob`, `GlueTrigger`, `GlueWorkflow`, `GlueBlueprint`, `GlueSecurityConfiguration` and `GlueUsageProfile`
- Data quality and detection: `GlueDataQualityRuleset`, `GlueDataQualityEvaluationConfig`, `GlueCustomEntityType` and `GlueMLTransform`
- Glossaries: `GlueGlossary` and `GlueGlossaryTerm`
- Zero-ETL integrations: `GlueIntegrationResourceProperty` and `GlueIntegrationTableProperties`

They are **Untested**. They only follow AWS's documentation, and deploy refuses to replace them. They don't manage tags. Connections aren't included, because Notation would store their passwords in its state. They have no Blood version.
