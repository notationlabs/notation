import { checked, options } from "src/resources/utils/checked-client";
import { optionalPackage } from "src/resources/utils/optional-package";

const CleanRoomsML = (
  await optionalPackage(
    "cleanroomsml",
    () => import("@notation/blueprints-aws-cleanroomsml"),
  )
).CleanRoomsML;

export const cleanRoomsMLClient = checked(
  "cleanroomsml",
  () => new CleanRoomsML(options()),
);
