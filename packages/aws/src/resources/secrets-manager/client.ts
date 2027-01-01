import { checked, options } from "src/resources/utils/checked-client";
import { optionalPackage } from "src/resources/utils/optional-package";

const SecretsManager = (
  await optionalPackage(
    "secrets-manager",
    () => import("@notation/blueprints-aws-secrets-manager"),
  )
).SecretsManager;

export const secretsManagerClient = checked(
  "secrets-manager",
  () => new SecretsManager(options()),
);
