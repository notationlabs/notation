import { checked, options } from "src/resources/utils/checked-client";
import { optionalPackage } from "src/resources/utils/optional-package";

const Bedrock = (
  await optionalPackage(
    "bedrock",
    () => import("@notation/blueprints-aws-bedrock"),
  )
).Bedrock;

export const bedrockClient = checked("bedrock", () => new Bedrock(options()));
