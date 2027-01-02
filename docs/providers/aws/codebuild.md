# AWS CodeBuild

CodeBuild fetches source code and runs commands on it in a container, such as tests or a compiler. A project says where the source is, which machine runs the build, and where the results go.

| Class                                   | Manages                                                  |
| :-------------------------------------- | :------------------------------------------------------- |
| [`CodeBuildProject`](#project)          | The settings of a build                                  |
| [`CodeBuildFleet`](#fleet)              | Machines that are reserved for your builds. **Untested** |
| [`CodeBuildReportGroup`](#report-group) | Where the reports of tests go. **Untested**              |

Notation doesn't start builds, and it doesn't manage webhooks or source credentials.

CodeBuild is an [optional service](./overview.md#optional-services), so install its package first:

```sh [Terminal]
@pm.add("@notation/blueprints-aws-codebuild")
```

Import the classes from the path of the service, `@notation/aws/resources/codebuild`.

## Project

This project runs the commands in `ci/buildspec.yml` of a repository:

```ts [infra/build.ts]
import { CodeBuildProject } from "@notation/aws/resources/codebuild";

export const tests = new CodeBuildProject("shop:tests", {
  config: {
    Name: "shop-tests",
    ServiceRole: "arn:aws:iam::123456789012:role/shop-build",
    Source: {
      type: "GITHUB",
      location: "https://github.com/example/shop.git",
      buildspec: "ci/buildspec.yml",
    },
    Artifacts: { type: "NO_ARTIFACTS" },
    Environment: {
      type: "LINUX_CONTAINER",
      image: "aws/codebuild/standard:7.0",
      computeType: "BUILD_GENERAL1_SMALL",
      environmentVariables: [
        {
          name: "NPM_TOKEN",
          type: "SECRETS_MANAGER",
          value: "shop/npm-token",
        },
      ],
    },
    TimeoutInMinutes: 15,
  },
});
```

The output is `Arn`. A project is free, and you pay for the minutes of its builds.

| Parameter                                                           | Description                                                                                                          |
| :------------------------------------------------------------------ | :------------------------------------------------------------------------------------------------------------------- |
| `Name`                                                              | Required. 2 to 150 letters, digits, `-` and `_`. Plan and deploy refuse to change it                                 |
| `ServiceRole`                                                       | Required. The ARN of the role of the builds, which `codebuild.amazonaws.com` must be able to assume                  |
| `Source`                                                            | Required. `type`, such as `"GITHUB"`, `"S3"` or `"CODEPIPELINE"`, and its `location`                                 |
| `Artifacts`                                                         | Required. Where the results go. `type` is `"NO_ARTIFACTS"`, `"S3"` or `"CODEPIPELINE"`                               |
| `Environment`                                                       | Required. The image and size of the machine                                                                          |
| `SourceVersion`                                                     | A commit, branch or tag, or the version of an S3 object                                                              |
| `SecondarySources`, `SecondarySourceVersions`, `SecondaryArtifacts` | Up to 12 more of each                                                                                                |
| `Cache`                                                             | Keeps files between builds. Default `{ type: "NO_CACHE" }`                                                           |
| `TimeoutInMinutes`, `QueuedTimeoutInMinutes`                        | How long a build can run, by default 60, and wait, by default 480                                                    |
| `EncryptionKey`                                                     | A KMS key for the artifacts. Default AWS's own key for S3                                                            |
| `VpcConfig`                                                         | The VPC, subnets and security groups of the builds. Default none                                                     |
| `LogsConfig`                                                        | By default, the logs go to CloudWatch and not to S3                                                                  |
| `BuildBatchConfig`                                                  | Settings for batch builds. Default none                                                                              |
| `ConcurrentBuildLimit`, `AutoRetryLimit`                            | How many builds can run at once, by default no limit, and how often CodeBuild retries a failed one, by default never |
| `FileSystemLocations`                                               | EFS file systems to mount                                                                                            |
| `BadgeEnabled`                                                      | Whether the project has a build badge. Default `false`                                                               |
| `ProjectVisibility`, `ResourceAccessRole`                           | Whether anyone can see the builds, and the role that reads their logs and artifacts. Default `"PRIVATE"`             |
| `Description`                                                       | Up to 255 characters                                                                                                 |
| `Tags`                                                              | An object. Deploy removes a tag that isn't in your code                                                              |

You can remove any optional parameter, and deploy then sets its default again. Deploy also finds a change that someone made outside Notation, such as a build machine that got `privilegedMode`.

**`ProjectVisibility: "PUBLIC_READ"` shows the logs and artifacts of all builds to everyone on the internet**, including earlier builds. They can contain secrets.

### Secrets

Notation would store these values in its [state](../../core/state.md) as text, and they can contain secrets. So `CodeBuildProject` refuses them:

| Value                                                                       | What to use instead                                                                                                                            |
| :-------------------------------------------------------------------------- | :--------------------------------------------------------------------------------------------------------------------------------------------- |
| An environment variable of the type `PLAINTEXT`                             | `PARAMETER_STORE` or `SECRETS_MANAGER`, with the name of the parameter or secret as `value`. Set a variable that isn't secret in the buildspec |
| The text of a buildspec                                                     | The path of a file in the source, or the ARN of a file in S3                                                                                   |
| A `location` with a user name or token, such as `https://token@example.com` | `auth` with a connection or a secret, such as `{ type: "CODECONNECTIONS", resource: "arn:..." }`                                               |

If someone adds one of these in AWS, deploy finds the change without showing the value, and removes it.

A project with the source type `NO_SOURCE` has no files, so its `buildspec` must be the ARN of a file in S3.

### Names, roles and failed deploys

**Deploy never takes over a project that already exists.** It fails if the name is taken. If a deploy was interrupted during the create, the next one can fail for this reason too. Check the project in CodeBuild, and delete it there only if it is yours.

CodeBuild can't use a new role for about 10 seconds, so deploy waits and tries again. If it still fails, check the trust policy of the role.

An update that CodeBuild refuses can still have changed some settings, such as the tags. Correct your code and deploy again.

**Deleting a project also deletes a webhook that was added to it.** Its past builds stay in CodeBuild. Plan and deploy refuse to replace a project for the same reason, so declare another project for a new name.

### Permissions

Deploy needs the permissions `CreateProject`, `BatchGetProjects`, `UpdateProject`, `UpdateProjectVisibility` and `DeleteProject` of `codebuild`, and `iam:PassRole` for each role that your code names. CodeBuild can also check permissions of the service role, such as `ec2:DescribeSubnets` for a project in a VPC.

## Fleet

> **`CodeBuildFleet` and `CodeBuildReportGroup` are Untested.** They only follow AWS's documentation. Try them on a stage without production builds first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) one of them, even with `--override-loss-protection`. You can still destroy them.

A fleet keeps machines ready, so that builds start at once:

```ts [infra/build.ts]
import { CodeBuildFleet } from "@notation/aws/resources/codebuild";

export const machines = new CodeBuildFleet("shop:machines", {
  config: {
    FleetName: "shop-machines",
    BaseCapacity: 1,
    EnvironmentType: "LINUX_CONTAINER",
    ComputeType: "BUILD_GENERAL1_SMALL",
    OverflowBehavior: "QUEUE",
  },
});
```

**AWS charges for the machines of a fleet all the time**, also while no build runs. Use the fleet in a project with `fleet: { fleetArn: machines.outputRef("Arn") }` in its `Environment`.

Everything except `FleetName` can change. Deploy refuses to remove an optional setting once it is set, because AWS doesn't document how. Set another value instead. `Tags` is a list, such as `[{ key: "team", value: "shop" }]`.

With the compute type `"ATTRIBUTE_BASED_COMPUTE"`, AWS returns the machine that it chose in `ComputeConfiguration`. If that differs from your code, each deploy updates the fleet again, so copy the returned values to your code.

Deploy waits until the fleet is active, and until it is gone after a destroy. AWS can go back to the old settings after an update that failed. The next deploy then finds the difference.

Deploy needs the permissions `CreateFleet`, `BatchGetFleets`, `UpdateFleet` and `DeleteFleet` of `codebuild`, and `iam:PassRole` for the role of the fleet.

## Report group

A report group collects the results of tests or the code coverage of builds:

```ts [infra/build.ts]
import { CodeBuildReportGroup } from "@notation/aws/resources/codebuild";

export const testReports = new CodeBuildReportGroup("shop:test-reports", {
  config: {
    ReportGroupName: "shop-test-reports",
    Type: "TEST",
    ExportConfig: { exportConfigType: "NO_EXPORT" },
  },
});
```

Use its output `Arn` in the `reports` section of the buildspec. With a name there, CodeBuild makes another report group.

`ReportGroupName` and `Type` can't change. To keep the raw results, set `exportConfigType` to `"S3"` and add `s3Destination`. `Tags` is a list, as for a fleet. Deploy fails if the name already exists.

**AWS refuses to delete a report group that has reports.** Delete the reports first, because deploy never deletes them.

Deploy needs the permissions `CreateReportGroup`, `BatchGetReportGroups`, `UpdateReportGroup` and `DeleteReportGroup` of `codebuild`.
