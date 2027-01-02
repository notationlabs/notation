import { checked, options } from "src/resources/utils/checked-client";
import { optionalPackage } from "src/resources/utils/optional-package";

const SecurityAgent = (
  await optionalPackage(
    "securityagent",
    () => import("@notation/blueprints-aws-securityagent"),
  )
).SecurityAgent;

export const securityAgentClient = checked(
  "securityagent",
  () => new SecurityAgent(options()),
);
