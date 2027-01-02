import { checked, options } from "src/resources/utils/checked-client";
import { optionalPackage } from "src/resources/utils/optional-package";

const IoTTwinMaker = (
  await optionalPackage(
    "iottwinmaker",
    () => import("@notation/blueprints-aws-iottwinmaker"),
  )
).IoTTwinMaker;

export const ioTTwinMakerClient = checked(
  "iottwinmaker",
  () => new IoTTwinMaker(options()),
);
