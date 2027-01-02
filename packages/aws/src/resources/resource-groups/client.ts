import { checked, options } from "src/resources/utils/checked-client";
import { optionalPackage } from "src/resources/utils/optional-package";

const ResourceGroups = (
  await optionalPackage(
    "resource-groups",
    () => import("@notation/blueprints-aws-resource-groups"),
  )
).ResourceGroups;

export const resourceGroupsClient = checked(
  "resource-groups",
  () => new ResourceGroups(options()),
);
