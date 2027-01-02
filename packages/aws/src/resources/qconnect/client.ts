import { checked, options } from "src/resources/utils/checked-client";
import { optionalPackage } from "src/resources/utils/optional-package";

const QInConnect = (
  await optionalPackage(
    "qconnect",
    () => import("@notation/blueprints-aws-qconnect"),
  )
).QInConnect;

export const qInConnectClient = checked(
  "qconnect",
  () => new QInConnect(options()),
);
