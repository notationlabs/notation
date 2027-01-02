import { checked, options } from "src/resources/utils/checked-client";
import { optionalPackage } from "src/resources/utils/optional-package";

const GlobalAccelerator = (
  await optionalPackage(
    "global-accelerator",
    () => import("@notation/blueprints-aws-global-accelerator"),
  )
).GlobalAccelerator;

export const globalAcceleratorClient = checked(
  "global-accelerator",
  () => new GlobalAccelerator(options()),
);
