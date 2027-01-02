---
"@notation/aws": minor
---

Add Untested resources for four optional AWS services. Install the Blueprints package of each service that you use, such as `@notation/blueprints-aws-kafka`, and import the classes from its path, such as `@notation/aws/resources/kafka`:

- `kafka`: `KafkaCluster`, `KafkaClusterPolicy`, `KafkaScramSecretAssociation` and `KafkaTopic`
- `emr`: `EMRCluster`, `EMRManagedScalingPolicy` and `EMRSecurityConfiguration`
- `memorydb`: `MemoryDBParameterGroup`
- `dax`: `DAXCluster`

They only follow AWS's documentation, and deploy refuses to replace them. `EMRCluster` takes no steps, configurations or arguments, because they can hold secrets. They have no Blood version.
