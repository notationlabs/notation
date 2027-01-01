import { checked, options } from "src/resources/utils/checked-client";
import { optionalPackage } from "src/resources/utils/optional-package";

const OpenSearchServerless = (
  await optionalPackage(
    "opensearchserverless",
    () => import("@notation/blueprints-aws-opensearchserverless"),
  )
).OpenSearchServerless;

export const openSearchServerlessClient = checked(
  "opensearchserverless",
  () => new OpenSearchServerless(options()),
);
