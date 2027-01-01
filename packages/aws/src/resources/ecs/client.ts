import { checked, options } from "src/resources/utils/checked-client";
import { optionalPackage } from "src/resources/utils/optional-package";

const ECS = (
  await optionalPackage("ecs", () => import("@notation/blueprints-aws-ecs"))
).ECS;

export const ecsClient = checked("ecs", () => new ECS(options()));
