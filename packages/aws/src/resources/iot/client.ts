import { checked, options } from "src/resources/utils/checked-client";
import { optionalPackage } from "src/resources/utils/optional-package";

const IoT = (
  await optionalPackage("iot", () => import("@notation/blueprints-aws-iot"))
).IoT;

export const ioTClient = checked("iot", () => new IoT(options()));
