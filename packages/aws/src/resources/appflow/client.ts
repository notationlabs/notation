import { checked, options } from "src/resources/utils/checked-client";
import { optionalPackage } from "src/resources/utils/optional-package";

const Appflow = (
  await optionalPackage(
    "appflow",
    () => import("@notation/blueprints-aws-appflow"),
  )
).Appflow;

export const appflowClient = checked("appflow", () => new Appflow(options()));
