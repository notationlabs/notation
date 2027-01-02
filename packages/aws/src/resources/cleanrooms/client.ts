import { checked, options } from "src/resources/utils/checked-client";
import { optionalPackage } from "src/resources/utils/optional-package";

const CleanRooms = (
  await optionalPackage(
    "cleanrooms",
    () => import("@notation/blueprints-aws-cleanrooms"),
  )
).CleanRooms;

export const cleanRoomsClient = checked(
  "cleanrooms",
  () => new CleanRooms(options()),
);
