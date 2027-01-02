import { checked, options } from "src/resources/utils/checked-client";
import { optionalPackage } from "src/resources/utils/optional-package";

const AmazonMSKConnect = (
  await optionalPackage(
    "kafkaconnect",
    () => import("@notation/blueprints-aws-kafkaconnect"),
  )
).AmazonMSKConnect;

export const amazonMSKConnectClient = checked(
  "kafkaconnect",
  () => new AmazonMSKConnect(options()),
);
