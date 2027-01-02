---
"@notation/aws": minor
---

Mark the most used resources that AWS charges for as tested, because their live tests now pass: `KMSKey`, `SecretsManagerSecret`, Application Load Balancers with their listeners, rules and certificates, `EC2NatGateway`, `EC2Instance`, `WAFV2WebACL`, `WAFV2WebACLAssociation`, `KinesisStream`, `KinesisStreamConsumer`, `ElastiCacheCacheCluster`, `ElastiCacheReplicationGroup`, `ElastiCacheUser`, `ElastiCacheUserGroup`, `RDSDBInstance`, `RDSDBCluster`, `RDSDBClusterEndpoint`, `RDSDBProxy`, `DocDBCluster`, `DocDBInstance`, `NeptuneDBCluster`, `NeptuneDBInstance`, `MemoryDBCluster`, `DAXCluster`, `OpenSearchDomain`, `EKSCluster`, `EKSNodegroup`, `EKSAddon`, `KafkaCluster`, `KafkaTopic` and `KafkaClusterPolicy`. The pages of the services say what the tests cover.

The tests found these problems, which are fixed:

- Each deploy updated a `KMSKey`, because KMS returns the policy with other white space. Each deploy also updated an `RDSDBProxy` whose `Auth` left out `ClientPasswordAuthType`.
- Deploy couldn't change the `Subnets` of an Application Load Balancer.
- Deploy couldn't add a replica to an `ElastiCacheReplicationGroup`.
- A destroy failed if AWS still kept a security group, subnet or internet gateway in use for a deleted load balancer. It now waits for up to 7 minutes.
- `DocDBInstance` and `MemoryDBCluster` required settings that AWS doesn't need, such as an SNS topic and a KMS key. They are now optional.
