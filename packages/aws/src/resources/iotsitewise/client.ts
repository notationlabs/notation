import { checked, options } from "src/resources/utils/checked-client";
import { optionalPackage } from "src/resources/utils/optional-package";

const IoTSiteWise = (
  await optionalPackage(
    "iotsitewise",
    () => import("@notation/blueprints-aws-iotsitewise"),
  )
).IoTSiteWise;

export const ioTSiteWiseClient = checked(
  "iotsitewise",
  () => new IoTSiteWise(options()),
);
