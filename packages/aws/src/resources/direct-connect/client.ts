import { checked, options } from "src/resources/utils/checked-client";
import { optionalPackage } from "src/resources/utils/optional-package";

const AWSDirectConnect = (
  await optionalPackage(
    "direct-connect",
    () => import("@notation/blueprints-aws-direct-connect"),
  )
).AWSDirectConnect;

export const awsDirectConnectClient = checked(
  "direct-connect",
  () => new AWSDirectConnect(options()),
);
