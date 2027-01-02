import { checked, options } from "src/resources/utils/checked-client";
import { optionalPackage } from "src/resources/utils/optional-package";

const Detective = (
  await optionalPackage(
    "detective",
    () => import("@notation/blueprints-aws-detective"),
  )
).Detective;

export const detectiveClient = checked(
  "detective",
  () => new Detective(options()),
);
