import { checked, options } from "src/resources/utils/checked-client";
import { optionalPackage } from "src/resources/utils/optional-package";

const Organizations = (
  await optionalPackage(
    "organizations",
    () => import("@notation/blueprints-aws-organizations"),
  )
).Organizations;

export const organizationsClient = checked(
  "organizations",
  () => new Organizations(options()),
);
