import { checked, options } from "src/resources/utils/checked-client";
import { optionalPackage } from "src/resources/utils/optional-package";

const BedrockAgent = (
  await optionalPackage(
    "bedrock-agent",
    () => import("@notation/blueprints-aws-bedrock-agent"),
  )
).BedrockAgent;

export const bedrockAgentClient = checked(
  "bedrock-agent",
  () => new BedrockAgent(options()),
);
