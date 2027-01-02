---
"@notation/aws": minor
---

Add Kubernetes clusters and node-based caches to the optional services EKS and ElastiCache:

- `EKSCluster` from `@notation/aws/resources/eks`
- `ElastiCacheReplicationGroup`, `ElastiCacheCacheCluster` and `ElastiCacheCacheParameterGroup` from `@notation/aws/resources/elasticache`

Deploy never takes over an existing one, and refuses changes that could lose data. It takes the AUTH token of a replication group only from a credential source, so that the token doesn't get into the state. All but `ElastiCacheCacheParameterGroup` are **Untested**, and deploy refuses to replace them. None of them has a Blood version.
