import { checked, options } from "src/resources/utils/checked-client";
import { optionalPackage } from "src/resources/utils/optional-package";

const AppStream = (
  await optionalPackage(
    "appstream",
    () => import("@notation/blueprints-aws-appstream"),
  )
).AppStream;

export const appStreamClient = checked(
  "appstream",
  () => new AppStream(options()),
);
