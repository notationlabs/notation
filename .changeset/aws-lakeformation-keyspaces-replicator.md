---
"@notation/aws": minor
---

Add Untested resources for access to a data lake, for Cassandra tables, and for the replication between Kafka clusters. Install the Blueprints package of each service that you use, such as `@notation/blueprints-aws-keyspaces`, and import the classes from its path, such as `@notation/aws/resources/keyspaces`:

- `lakeformation`: `LakeFormationDataLakeSettings`, `LakeFormationPermissionGrant`, `LakeFormationDataCellsFilter`, `LakeFormationLFTag` and `LakeFormationLFTagAssignment`
- `keyspaces`: `KeyspacesKeyspace` and `KeyspacesTable`
- `kafka`: `KafkaReplicator`

They only follow AWS's documentation, and deploy refuses to replace them. Deploy refuses to delete a keyspace that has tables, and to remove a data lake administrator that it didn't add. They have no Blood version.
