import type { ECRRepository } from "src/resources/ecr";

type Config = NonNullable<
  ConstructorParameters<typeof ECRRepository>[1]
>["config"];

export const example = (prefix: string) => ({
  config: {
    RepositoryName: `${prefix}/api`,
    ImageTagMutability: "IMMUTABLE_WITH_EXCLUSION",
    // Not in alphabetical order, so that the unchanged deploy shows whether
    // ECR keeps the order.
    ImageTagMutabilityExclusionFilters: [
      { filterType: "WILDCARD", filter: "latest" },
      { filterType: "WILDCARD", filter: "dev-*" },
    ],
    ImageScanningConfiguration: { scanOnPush: true },
    Tags: { run: prefix, stage: "one" },
  } satisfies Config,
  drift: {
    RepositoryName: `${prefix}/api`,
    ImageTagMutability: "MUTABLE",
    Tags: { run: prefix, added: "outside" },
  } satisfies Config,
  // Leaves out the filters, the scan setting and a tag.
  changed: {
    RepositoryName: `${prefix}/api`,
    ImageTagMutability: "IMMUTABLE",
    Tags: { run: prefix },
  } satisfies Config,
});
