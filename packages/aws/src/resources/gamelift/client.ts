import { checked, options } from "src/resources/utils/checked-client";
import { optionalPackage } from "src/resources/utils/optional-package";

const GameLift = (
  await optionalPackage(
    "gamelift",
    () => import("@notation/blueprints-aws-gamelift"),
  )
).GameLift;

export const gameLiftClient = checked(
  "gamelift",
  () => new GameLift(options()),
);
