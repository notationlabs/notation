import { checked, options } from "src/resources/utils/checked-client";
import { optionalPackage } from "src/resources/utils/optional-package";

const GameLiftStreams = (
  await optionalPackage(
    "gameliftstreams",
    () => import("@notation/blueprints-aws-gameliftstreams"),
  )
).GameLiftStreams;

export const gameLiftStreamsClient = checked(
  "gameliftstreams",
  () => new GameLiftStreams(options()),
);
