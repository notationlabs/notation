import { LambdaIamRole } from "src/resources/lambda";

const trustPolicy = {
  Version: "2012-10-17",
  Statement: [
    {
      Effect: "Allow",
      Principal: { Service: "codebuild.amazonaws.com" },
      Action: "sts:AssumeRole",
    },
  ],
};

/** Nothing starts a build, so the role needs no permissions. */
export function example(prefix: string) {
  // No resource of this package makes a role that CodeBuild can assume.
  const role = new LambdaIamRole("role");
  role.deriveParams = async () => ({
    AssumeRolePolicyDocument: JSON.stringify(trustPolicy),
  });
  const environment = {
    type: "LINUX_CONTAINER" as const,
    image: "aws/codebuild/amazonlinux-x86_64-standard:5.0",
    computeType: "BUILD_GENERAL1_SMALL" as const,
  };
  const fixed = {
    Name: `${prefix}-build`,
    ServiceRole: role.outputRef("Arn"),
    Source: {
      type: "GITHUB" as const,
      location: "https://github.com/aws/aws-cli.git",
      buildspec: "ci/buildspec.yml",
    },
    Artifacts: { type: "NO_ARTIFACTS" as const },
  };
  return {
    dependencies: { role },
    config: {
      ...fixed,
      Description: "first",
      SourceVersion: "develop",
      Environment: {
        ...environment,
        environmentVariables: [
          {
            name: "API_KEY",
            type: "PARAMETER_STORE" as const,
            value: `/${prefix}/api-key`,
          },
        ],
      },
      Cache: { type: "LOCAL" as const, modes: ["LOCAL_SOURCE_CACHE" as const] },
      TimeoutInMinutes: 15,
      QueuedTimeoutInMinutes: 30,
      BuildBatchConfig: { serviceRole: role.outputRef("Arn") },
      ConcurrentBuildLimit: 1,
      AutoRetryLimit: 1,
      LogsConfig: {
        cloudWatchLogs: { status: "ENABLED" as const, groupName: prefix },
      },
      Tags: { run: prefix, stage: "one" },
    },
    // Leaves out most fields, so that the update sets them back.
    changed: {
      ...fixed,
      Environment: { ...environment, image: "aws/codebuild/standard:7.0" },
      Tags: { run: prefix },
    },
    drift: {
      ...fixed,
      Description: "changed outside",
      Environment: { ...environment, privilegedMode: true },
      LogsConfig: { cloudWatchLogs: { status: "DISABLED" as const } },
      ConcurrentBuildLimit: 2,
      Tags: { run: prefix, added: "outside" },
    },
  };
}
