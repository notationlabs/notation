import { checked, options } from "src/resources/utils/checked-client";
import { optionalPackage } from "src/resources/utils/optional-package";

const DirectoryService = (
  await optionalPackage(
    "directory-service",
    () => import("@notation/blueprints-aws-directory-service"),
  )
).DirectoryService;

export const directoryServiceClient = checked(
  "directory-service",
  () => new DirectoryService(options()),
);
