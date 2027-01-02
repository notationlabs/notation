import { checked, options } from "src/resources/utils/checked-client";
import { optionalPackage } from "src/resources/utils/optional-package";

const DatabaseMigrationService = (
  await optionalPackage(
    "database-migration-service",
    () => import("@notation/blueprints-aws-database-migration-service"),
  )
).DatabaseMigrationService;

export const databaseMigrationServiceClient = checked(
  "database-migration-service",
  () => new DatabaseMigrationService(options()),
);
