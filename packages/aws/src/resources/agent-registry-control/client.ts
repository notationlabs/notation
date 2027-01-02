import { checked, options } from "src/resources/utils/checked-client";
import { optionalPackage } from "src/resources/utils/optional-package";

const AgentRegistryControl = (
  await optionalPackage(
    "agent-registry-control",
    () => import("@notation/blueprints-aws-agent-registry-control"),
  )
).AgentRegistryControl;

export const agentRegistryControlClient = checked(
  "agent-registry-control",
  () => new AgentRegistryControl(options()),
);
