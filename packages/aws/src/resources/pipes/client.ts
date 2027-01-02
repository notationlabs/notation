import { checked, options } from "src/resources/utils/checked-client";
import { optionalPackage } from "src/resources/utils/optional-package";

const EventBridgePipes = (
  await optionalPackage("pipes", () => import("@notation/blueprints-aws-pipes"))
).EventBridgePipes;

export const eventBridgePipesClient = checked(
  "pipes",
  () => new EventBridgePipes(options()),
);
