---
"@notation/aws": minor
---

Add seven resources to the optional services EKS, ElastiCache and EFS:

- `EKSNodegroup` and `EKSIdentityProviderConfig` from `@notation/aws/resources/eks`
- `ElastiCacheUser` and `ElastiCacheUserGroup` from `@notation/aws/resources/elasticache`
- `EFSFileSystemPolicy`, `EFSLifecycleConfiguration` and `EFSBackupPolicy` from `@notation/aws/resources/efs`

They are all **Untested**, and deploy refuses to replace them. Deploy never takes over an existing one, and refuses to remove nodes that something else added to a node group. It takes the passwords of a user only from credential sources, so that they don't get into the state. None of them has a Blood version.
