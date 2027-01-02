import { checked, options } from "src/resources/utils/checked-client";
import { optionalPackage } from "src/resources/utils/optional-package";

const Location = (
  await optionalPackage(
    "location",
    () => import("@notation/blueprints-aws-location"),
  )
).Location;

export const locationClient = checked(
  "location",
  () => new Location(options()),
);
