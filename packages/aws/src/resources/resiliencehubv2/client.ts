import { checked, options } from "src/resources/utils/checked-client";
import { optionalPackage } from "src/resources/utils/optional-package";

const NextGenerationResilienceHub = (
  await optionalPackage(
    "resiliencehubv2",
    () => import("@notation/blueprints-aws-resiliencehubv2"),
  )
).NextGenerationResilienceHub;

export const nextGenerationResilienceHubClient = checked(
  "resiliencehubv2",
  () => new NextGenerationResilienceHub(options()),
);
