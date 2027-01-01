import { checked, options } from "src/resources/utils/checked-client";
import { optionalPackage } from "src/resources/utils/optional-package";

const PCAConnectorSCEP = (
  await optionalPackage(
    "pca-connector-scep",
    () => import("@notation/blueprints-aws-pca-connector-scep"),
  )
).PCAConnectorSCEP;

export const pcaConnectorSCEPClient = checked(
  "pca-connector-scep",
  () => new PCAConnectorSCEP(options()),
);
