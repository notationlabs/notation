import { checked, options } from "src/resources/utils/checked-client";
import { optionalPackage } from "src/resources/utils/optional-package";

const IoTWireless = (
  await optionalPackage(
    "iot-wireless",
    () => import("@notation/blueprints-aws-iot-wireless"),
  )
).IoTWireless;

export const ioTWirelessClient = checked(
  "iot-wireless",
  () => new IoTWireless(options()),
);
