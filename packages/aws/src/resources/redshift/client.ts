import { checked, options } from "src/resources/utils/checked-client";
import { optionalPackage } from "src/resources/utils/optional-package";

const Redshift = (
  await optionalPackage(
    "redshift",
    () => import("@notation/blueprints-aws-redshift"),
  )
).Redshift;

export const redshiftClient = checked(
  "redshift",
  () => new Redshift(options()),
);
