import { checked, options } from "src/resources/utils/checked-client";
import { optionalPackage } from "src/resources/utils/optional-package";

const EC2 = (
  await optionalPackage("ec2", () => import("@notation/blueprints-aws-ec2"))
).EC2;

export const ec2Client = checked("ec2", () => new EC2(options()));
