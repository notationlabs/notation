---
"@notation/aws": minor
---

Add Amazon ElastiCache and Amazon RDS as optional services. Install `@notation/blueprints-aws-elasticache` or `@notation/blueprints-aws-rds`, and import the classes from `@notation/aws/resources/elasticache` or `@notation/aws/resources/rds`:

- ElastiCache: `ElastiCacheServerlessCache`, `ElastiCacheServerlessCacheSnapshot`, `ElastiCacheSnapshot`, `ElastiCacheCacheSubnetGroup` and `ElastiCacheCacheSecurityGroup`
- RDS: `RDSDBProxy`, `RDSDBProxyEndpoint`, `RDSDBClusterEndpoint`, `RDSDBShardGroup`, `RDSGlobalCluster` and `RDSBlueGreenDeployment`

They are **Untested**. They only follow AWS's documentation, and deploy refuses to replace them. They have no Blood version.
