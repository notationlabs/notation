import { checked, options } from "src/resources/utils/checked-client";
import { optionalPackage } from "src/resources/utils/optional-package";

const KinesisVideo = (
  await optionalPackage(
    "kinesis-video",
    () => import("@notation/blueprints-aws-kinesis-video"),
  )
).KinesisVideo;

export const kinesisVideoClient = checked(
  "kinesis-video",
  () => new KinesisVideo(options()),
);
