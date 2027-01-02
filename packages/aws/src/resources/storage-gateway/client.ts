import { checked, options } from "src/resources/utils/checked-client";
import { optionalPackage } from "src/resources/utils/optional-package";

const StorageGateway = (
  await optionalPackage(
    "storage-gateway",
    () => import("@notation/blueprints-aws-storage-gateway"),
  )
).StorageGateway;

export const storageGatewayClient = checked(
  "storage-gateway",
  () => new StorageGateway(options()),
);
