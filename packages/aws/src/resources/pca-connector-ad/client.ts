import { checked, options } from "src/resources/utils/checked-client";
import { optionalPackage } from "src/resources/utils/optional-package";

const PrivateCAConnectorForAD = (
  await optionalPackage(
    "pca-connector-ad",
    () => import("@notation/blueprints-aws-pca-connector-ad"),
  )
).PrivateCAConnectorForAD;

export const privateCAConnectorForADClient = checked(
  "pca-connector-ad",
  () => new PrivateCAConnectorForAD(options()),
);
