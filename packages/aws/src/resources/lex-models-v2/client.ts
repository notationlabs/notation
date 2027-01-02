import { checked, options } from "src/resources/utils/checked-client";
import { optionalPackage } from "src/resources/utils/optional-package";

const AmazonLexV2 = (
  await optionalPackage(
    "lex-models-v2",
    () => import("@notation/blueprints-aws-lex-models-v2"),
  )
).AmazonLexV2;

export const amazonLexV2Client = checked(
  "lex-models-v2",
  () => new AmazonLexV2(options()),
);
