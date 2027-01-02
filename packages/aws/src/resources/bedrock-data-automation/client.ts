import { checked, options } from "src/resources/utils/checked-client";
import { optionalPackage } from "src/resources/utils/optional-package";

const BedrockDataAutomation = (
  await optionalPackage(
    "bedrock-data-automation",
    () => import("@notation/blueprints-aws-bedrock-data-automation"),
  )
).BedrockDataAutomation;

export const bedrockDataAutomationClient = checked(
  "bedrock-data-automation",
  () => new BedrockDataAutomation(options()),
);
