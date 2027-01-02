---
"@notation/aws": minor
---

Add 12 resources of 4 optional AWS services:

- `codebuild`: `CodeBuildWebhook`, `CodeBuildManualWebhook` and `CodeBuildSourceCredential`
- `database-migration-service`: `DatabaseMigrationServiceReplicationConfig` and `DatabaseMigrationServiceReplicationInstance`
- `elastic-beanstalk`: `ElasticBeanstalkConfigurationTemplate` and `ElasticBeanstalkEnvironment`
- `lightsail`: `LightsailDisk`, `LightsailGeneratedKeyPair`, `LightsailInstance`, `LightsailKeyPair` and `LightsailStaticIp`

They are **Untested**. They only follow AWS's documentation, and deploy refuses to replace them. None of them has a Blood version. The private key of `LightsailGeneratedKeyPair`, and the address and secret of `CodeBuildManualWebhook`, are credentials that the state never holds.
