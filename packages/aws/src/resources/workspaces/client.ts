import { checked, options } from "src/resources/utils/checked-client";
import { optionalPackage } from "src/resources/utils/optional-package";

const WorkSpaces = (
  await optionalPackage(
    "workspaces",
    () => import("@notation/blueprints-aws-workspaces"),
  )
).WorkSpaces;

export const workSpacesClient = checked(
  "workspaces",
  () => new WorkSpaces(options()),
);
