import { checked, options } from "src/resources/utils/checked-client";
import { optionalPackage } from "src/resources/utils/optional-package";

const AmazonOpenSearchMemory = (
  await optionalPackage(
    "opensearchmemory",
    () => import("@notation/blueprints-aws-opensearchmemory"),
  )
).AmazonOpenSearchMemory;

export const amazonOpenSearchMemoryClient = checked(
  "opensearchmemory",
  () => new AmazonOpenSearchMemory(options()),
);
