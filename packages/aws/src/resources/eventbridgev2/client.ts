import { checked, options } from "src/resources/utils/checked-client";
import { optionalPackage } from "src/resources/utils/optional-package";

const EventBridgeV2 = (
  await optionalPackage(
    "eventbridgev2",
    () => import("@notation/blueprints-aws-eventbridgev2"),
  )
).EventBridgeV2;

export const eventBridgeV2Client = checked(
  "eventbridgev2",
  () => new EventBridgeV2(options()),
);
