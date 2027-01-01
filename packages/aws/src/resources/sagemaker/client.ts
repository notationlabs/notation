import { checked, options } from "src/resources/utils/checked-client";
import { optionalPackage } from "src/resources/utils/optional-package";

const SageMaker = (
  await optionalPackage(
    "sagemaker",
    () => import("@notation/blueprints-aws-sagemaker"),
  )
).SageMaker;

export const sageMakerClient = checked(
  "sagemaker",
  () => new SageMaker(options()),
);
