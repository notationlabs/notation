import { checked, options } from "src/resources/utils/checked-client";
import { optionalPackage } from "src/resources/utils/optional-package";

const Inspector2 = (
  await optionalPackage(
    "inspector2",
    () => import("@notation/blueprints-aws-inspector2"),
  )
).Inspector2;

export const inspector2Client = checked(
  "inspector2",
  () => new Inspector2(options()),
);
