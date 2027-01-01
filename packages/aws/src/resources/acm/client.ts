import { checked, options } from "src/resources/utils/checked-client";
import { optionalPackage } from "src/resources/utils/optional-package";

const AWSCertificateManager = (
  await optionalPackage("acm", () => import("@notation/blueprints-aws-acm"))
).AWSCertificateManager;

export const awsCertificateManagerClient = checked(
  "acm",
  () => new AWSCertificateManager(options()),
);
