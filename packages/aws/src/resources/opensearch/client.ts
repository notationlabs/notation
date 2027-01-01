import { checked, options } from "src/resources/utils/checked-client";
import { optionalPackage } from "src/resources/utils/optional-package";

const AmazonOpenSearchService = (
  await optionalPackage(
    "opensearch",
    () => import("@notation/blueprints-aws-opensearch"),
  )
).AmazonOpenSearchService;

export const amazonOpenSearchServiceClient = checked(
  "opensearch",
  () => new AmazonOpenSearchService(options()),
);
