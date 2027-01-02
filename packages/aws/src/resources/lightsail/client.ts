import { checked, options } from "src/resources/utils/checked-client";
import { optionalPackage } from "src/resources/utils/optional-package";

const Lightsail = (
  await optionalPackage(
    "lightsail",
    () => import("@notation/blueprints-aws-lightsail"),
  )
).Lightsail;

export const lightsailClient = checked(
  "lightsail",
  () => new Lightsail(options()),
);
