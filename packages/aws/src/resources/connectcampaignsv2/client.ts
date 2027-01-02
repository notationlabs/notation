import { checked, options } from "src/resources/utils/checked-client";
import { optionalPackage } from "src/resources/utils/optional-package";

const ConnectCampaignsV2 = (
  await optionalPackage(
    "connectcampaignsv2",
    () => import("@notation/blueprints-aws-connectcampaignsv2"),
  )
).ConnectCampaignsV2;

export const connectCampaignsV2Client = checked(
  "connectcampaignsv2",
  () => new ConnectCampaignsV2(options()),
);
