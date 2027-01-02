import { checked, options } from "src/resources/utils/checked-client";
import { optionalPackage } from "src/resources/utils/optional-package";

const TransferFamily = (
  await optionalPackage(
    "transfer",
    () => import("@notation/blueprints-aws-transfer"),
  )
).TransferFamily;

export const transferFamilyClient = checked(
  "transfer",
  () => new TransferFamily(options()),
);
