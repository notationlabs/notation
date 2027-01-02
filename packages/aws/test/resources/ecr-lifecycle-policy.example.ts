import { ECRRepository, type ECRLifecyclePolicyRule } from "src/resources/ecr";

export function example(prefix: string) {
  const repository = new ECRRepository("repository", {
    config: { RepositoryName: prefix },
  });
  // The repository has no images, so the rules never delete any.
  const policy = (days: number) => ({
    RepositoryName: repository.outputRef("RepositoryName"),
    Policy: {
      // Not in the order of their priorities.
      rules: [
        {
          rulePriority: 2,
          description: "Keep 100 images",
          selection: {
            tagStatus: "any",
            countType: "imageCountMoreThan",
            countNumber: 100,
          },
          action: { type: "expire" },
        },
        {
          rulePriority: 1,
          selection: {
            tagStatus: "untagged",
            countType: "sinceImagePushed",
            countUnit: "days",
            countNumber: days,
          },
          action: { type: "expire" },
        },
      ] as ECRLifecyclePolicyRule[],
    },
  });
  return {
    dependencies: { repository },
    config: policy(14),
    drift: policy(30),
    changed: policy(7),
  };
}
