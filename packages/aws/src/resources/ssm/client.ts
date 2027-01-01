import { checked, options } from "src/resources/utils/checked-client";
import { optionalPackage } from "src/resources/utils/optional-package";

const SystemsManager = (
  await optionalPackage("ssm", () => import("@notation/blueprints-aws-ssm"))
).SystemsManager;

export const systemsManagerClient = checked(
  "ssm",
  () => new SystemsManager(options()),
);
