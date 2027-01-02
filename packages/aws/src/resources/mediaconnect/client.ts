import { checked, options } from "src/resources/utils/checked-client";
import { optionalPackage } from "src/resources/utils/optional-package";

const MediaConnect = (
  await optionalPackage(
    "mediaconnect",
    () => import("@notation/blueprints-aws-mediaconnect"),
  )
).MediaConnect;

export const mediaConnectClient = checked(
  "mediaconnect",
  () => new MediaConnect(options()),
);
