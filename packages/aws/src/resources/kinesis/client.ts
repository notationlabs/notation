import { checked, options } from "src/resources/utils/checked-client";
import { optionalPackage } from "src/resources/utils/optional-package";

const Kinesis = (
  await optionalPackage(
    "kinesis",
    () => import("@notation/blueprints-aws-kinesis"),
  )
).Kinesis;

export const kinesisClient = checked("kinesis", () => new Kinesis(options()));
