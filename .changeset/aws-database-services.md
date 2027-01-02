---
"@notation/aws": minor
---

Add resources of eight optional AWS services. Install the package of a service, such as `@notation/blueprints-aws-memorydb`, and import its classes from `@notation/aws/resources/<service>`:

- `database-migration-service`: `DatabaseMigrationServiceReplicationSubnetGroup`, `DatabaseMigrationServiceInstanceProfile`, `DatabaseMigrationServiceMigrationProject`, `DatabaseMigrationServiceDataMigration` and `DatabaseMigrationServiceEventSubscription`
- `docdb`: `DocDBSubnetGroup`, `DocDBInstance` and `DocDBClusterSnapshot`
- `docdb-elastic`: `DocDBElasticClusterSnapshot`
- `neptune`: `NeptuneDBSubnetGroup`, `NeptuneDBClusterEndpoint`, `NeptuneDBClusterSnapshot` and `NeptuneGlobalCluster`
- `neptune-graph`: `NeptuneAnalyticsPrivateGraphEndpoint`
- `memorydb`: `MemoryDBSubnetGroup`, `MemoryDBCluster` and `MemoryDBMultiRegionCluster`
- `dax`: `DAXSubnetGroup` and `DAXParameterGroup`
- `keyspaces`: `KeyspacesUserDefinedType`

They are all untested, so deploy refuses to replace them. None of them has a Blood version.
