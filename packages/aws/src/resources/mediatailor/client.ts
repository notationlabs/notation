import { checked, options } from "src/resources/utils/checked-client";
import { optionalPackage } from "src/resources/utils/optional-package";

const MediaTailor = (
  await optionalPackage(
    "mediatailor",
    () => import("@notation/blueprints-aws-mediatailor"),
  )
).MediaTailor;

export const mediaTailorClient = checked(
  "mediatailor",
  () => new MediaTailor(options()),
);
