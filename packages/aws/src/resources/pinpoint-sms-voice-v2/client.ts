import { checked, options } from "src/resources/utils/checked-client";
import { optionalPackage } from "src/resources/utils/optional-package";

const AWSEndUserMessagingSMS = (
  await optionalPackage(
    "pinpoint-sms-voice-v2",
    () => import("@notation/blueprints-aws-pinpoint-sms-voice-v2"),
  )
).AWSEndUserMessagingSMS;

export const awsEndUserMessagingSMSClient = checked(
  "pinpoint-sms-voice-v2",
  () => new AWSEndUserMessagingSMS(options()),
);
