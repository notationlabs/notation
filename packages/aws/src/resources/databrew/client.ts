import { checked, options } from "src/resources/utils/checked-client";
import { optionalPackage } from "src/resources/utils/optional-package";

const DataBrew = (
  await optionalPackage(
    "databrew",
    () => import("@notation/blueprints-aws-databrew"),
  )
).DataBrew;

export const dataBrewClient = checked(
  "databrew",
  () => new DataBrew(options()),
);
