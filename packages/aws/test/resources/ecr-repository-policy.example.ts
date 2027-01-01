import { ECRRepository } from "src/resources/ecr";

export function example(prefix: string) {
  const repository = new ECRRepository("repository", {
    config: { RepositoryName: prefix },
  });
  const policy = (Action: string | string[]) => ({
    RepositoryName: repository.outputRef("RepositoryName"),
    Policy: {
      Version: "2012-10-17" as const,
      Statement: [
        {
          Sid: "LambdaPull",
          Effect: "Allow" as const,
          Principal: { Service: "lambda.amazonaws.com" },
          Action,
        },
      ],
    },
  });
  return {
    dependencies: { repository },
    // One action in a list, which ECR can return as a string.
    config: policy(["ecr:BatchGetImage"]),
    // A string, because the test compares this with the document of ECR.
    drift: policy("ecr:DescribeImages"),
    changed: policy(["ecr:GetDownloadUrlForLayer", "ecr:BatchGetImage"]),
  };
}
