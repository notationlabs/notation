import { checked, options } from "src/resources/utils/checked-client";
import { optionalPackage } from "src/resources/utils/optional-package";

const Macie2 = (
  await optionalPackage(
    "macie2",
    () => import("@notation/blueprints-aws-macie2"),
  )
).Macie2;

export const macie2Client = checked("macie2", () => new Macie2(options()));
