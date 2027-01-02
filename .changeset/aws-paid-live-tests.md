---
"@notation/aws": minor
---

Mark the most used resources that AWS charges for as tested, because their live tests now pass: `KMSKey`, `SecretsManagerSecret`, Application Load Balancers with their listeners, rules and certificates, `EC2NatGateway`, `EC2Instance`, `WAFV2WebACL`, `WAFV2WebACLAssociation`, `KinesisStream`, `KinesisStreamConsumer`, `ElastiCacheCacheCluster`, `ElastiCacheReplicationGroup`, `ElastiCacheUser`, `ElastiCacheUserGroup`, `RDSDBInstance`, `RDSDBCluster`, `RDSDBClusterEndpoint`, `RDSDBProxy`, `DocDBCluster`, `DocDBInstance`, `NeptuneDBCluster`, `NeptuneDBInstance`, `MemoryDBCluster`, `DAXCluster`, `OpenSearchDomain`, `EKSCluster`, `EKSNodegroup`, `EKSAddon`, `KafkaCluster`, `KafkaTopic` and `KafkaClusterPolicy`. The pages of the services say what the tests cover.

The tests found these problems, which are fixed:

- Each deploy updated a `KMSKey`, because KMS returns the policy with other white space. Each deploy also updated an `RDSDBProxy` whose `Auth` left out `ClientPasswordAuthType`.
- Deploy couldn't change the `Subnets` of an Application Load Balancer.
- Deploy couldn't create a `DAXCluster`, `MemoryDBCluster` or `OpenSearchDomain`, because it took AWS's answer that the name doesn't exist yet for a failure. The same problem is fixed for other services whose errors have another HTTP status or name than AWS documents, such as RDS, Neptune and Redshift. Deploy also couldn't create a `SageMakerProcessingJob` or any Transcribe resource, for the same reason. Deploy now also notices if someone deleted an Athena named query, a Batch consumable resource, an EC2 IPAM, an IPAM pool or a VPC endpoint notification, or the Auto Scaling group of a policy or a scheduled action.
- Deploy couldn't update a `MemoryDBCluster`. MemoryDB refuses several kinds of changes in the same request, so deploy now makes them one after the other. It also notices if someone changed `NumReplicasPerShard`.
- Deploy gave up before a `KafkaCluster` was ready, which can take more than 30 minutes, and before DAX could use a new IAM role.
- Deploy couldn't add a replica to an `ElastiCacheReplicationGroup`, or change its tags right after another change.
- A destroy failed if AWS still kept a security group, subnet or internet gateway in use for a deleted load balancer. It now waits for up to 7 minutes.
- `DocDBInstance` and `MemoryDBCluster` required settings that AWS doesn't need, such as an SNS topic and a KMS key. They are now optional.

Deploy refuses to replace an `EC2NatGateway`, `RDSDBProxy`, `RDSDBClusterEndpoint`, `DocDBInstance` or `KinesisStreamConsumer`, because that would cut off what uses it.
