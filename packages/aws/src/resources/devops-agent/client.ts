import { checked, options } from "src/resources/utils/checked-client";
import { optionalPackage } from "src/resources/utils/optional-package";

const DevOpsAgent = (
  await optionalPackage(
    "devops-agent",
    () => import("@notation/blueprints-aws-devops-agent"),
  )
).DevOpsAgent;

export const devOpsAgentClient = checked(
  "devops-agent",
  () => new DevOpsAgent(options()),
);
