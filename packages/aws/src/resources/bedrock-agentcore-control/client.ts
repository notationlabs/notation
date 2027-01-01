import { checked, options } from "src/resources/utils/checked-client";
import { optionalPackage } from "src/resources/utils/optional-package";

const BedrockAgentCoreControl = (
  await optionalPackage(
    "bedrock-agentcore-control",
    () => import("@notation/blueprints-aws-bedrock-agentcore-control"),
  )
).BedrockAgentCoreControl;

export const bedrockAgentCoreControlClient = checked(
  "bedrock-agentcore-control",
  () => new BedrockAgentCoreControl(options()),
);
