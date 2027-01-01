import { checked, options } from "src/resources/utils/checked-client";
import { optionalPackage } from "src/resources/utils/optional-package";

const AmazonWorkSpacesSecureBrowser = (
  await optionalPackage(
    "workspaces-web",
    () => import("@notation/blueprints-aws-workspaces-web"),
  )
).AmazonWorkSpacesSecureBrowser;

export const amazonWorkSpacesSecureBrowserClient = checked(
  "workspaces-web",
  () => new AmazonWorkSpacesSecureBrowser(options()),
);
