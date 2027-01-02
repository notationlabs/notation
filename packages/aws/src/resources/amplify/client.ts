import { checked, options } from "src/resources/utils/checked-client";
import { optionalPackage } from "src/resources/utils/optional-package";

const Amplify = (
  await optionalPackage(
    "amplify",
    () => import("@notation/blueprints-aws-amplify"),
  )
).Amplify;

export const amplifyClient = checked("amplify", () => new Amplify(options()));
