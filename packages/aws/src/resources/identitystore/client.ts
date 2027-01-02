import { checked, options } from "src/resources/utils/checked-client";
import { optionalPackage } from "src/resources/utils/optional-package";

const IdentityStore = (
  await optionalPackage(
    "identitystore",
    () => import("@notation/blueprints-aws-identitystore"),
  )
).IdentityStore;

export const identityStoreClient = checked(
  "identitystore",
  () => new IdentityStore(options()),
);
