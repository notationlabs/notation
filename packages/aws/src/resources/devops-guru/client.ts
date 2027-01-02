import { checked, options } from "src/resources/utils/checked-client";
import { optionalPackage } from "src/resources/utils/optional-package";

const DevOpsGuru = (
  await optionalPackage(
    "devops-guru",
    () => import("@notation/blueprints-aws-devops-guru"),
  )
).DevOpsGuru;

export const devOpsGuruClient = checked(
  "devops-guru",
  () => new DevOpsGuru(options()),
);
