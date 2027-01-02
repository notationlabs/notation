import { checked, options } from "src/resources/utils/checked-client";
import { optionalPackage } from "src/resources/utils/optional-package";

const MediaLive = (
  await optionalPackage(
    "medialive",
    () => import("@notation/blueprints-aws-medialive"),
  )
).MediaLive;

export const mediaLiveClient = checked(
  "medialive",
  () => new MediaLive(options()),
);
