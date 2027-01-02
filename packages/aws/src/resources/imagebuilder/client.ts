import { checked, options } from "src/resources/utils/checked-client";
import { optionalPackage } from "src/resources/utils/optional-package";

const Imagebuilder = (
  await optionalPackage(
    "imagebuilder",
    () => import("@notation/blueprints-aws-imagebuilder"),
  )
).Imagebuilder;

export const imagebuilderClient = checked(
  "imagebuilder",
  () => new Imagebuilder(options()),
);
