import { checked, options } from "src/resources/utils/checked-client";
import { optionalPackage } from "src/resources/utils/optional-package";

const Keyspaces = (
  await optionalPackage(
    "keyspaces",
    () => import("@notation/blueprints-aws-keyspaces"),
  )
).Keyspaces;

export const keyspacesClient = checked(
  "keyspaces",
  () => new Keyspaces(options()),
);
