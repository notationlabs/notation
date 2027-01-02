# AWS CodeBuild

CodeBuild fetches source code and runs commands on it in a container, such as tests or a compiler. A project says where the source is, which machine runs the build, and where the results go.

| Class                                                      | Manages                                                                    |
| :--------------------------------------------------------- | :------------------------------------------------------------------------- |
| [`CodeBuildProject`](#project)                             | The settings of a build                                                    |
| [`CodeBuildFleet`](#fleet)                                 | Machines that are reserved for your builds. **Untested**                   |
| [`CodeBuildReportGroup`](#report-group)                    | Where the reports of tests go. **Untested**                                |
| [`CodeBuildWebhook`](#webhook)                             | Starts builds on events of a repository. **Untested**                      |
| [`CodeBuildManualWebhook`](#register-the-webhook-yourself) | The same, for a webhook that you register in GitHub yourself. **Untested** |
| [`CodeBuildSourceCredential`](#source-credential)          | The login of an account for a source provider. **Untested**                |

Notation doesn't start builds.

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

**Deleting a project also deletes its webhook.** Its past builds stay in CodeBuild. Plan and deploy refuse to replace a project for the same reason, so declare another project for a new name.

### Permissions

Deploy needs the permissions `CreateProject`, `BatchGetProjects`, `UpdateProject`, `UpdateProjectVisibility` and `DeleteProject` of `codebuild`, and `iam:PassRole` for each role that your code names. CodeBuild can also check permissions of the service role, such as `ec2:DescribeSubnets` for a project in a VPC.

## Fleet

> **Every class except `CodeBuildProject` is Untested.** They only follow AWS's documentation. Try them on a stage without production builds first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) one of them, even with `--override-loss-protection`. You can still destroy them.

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

## Webhook

> **`CodeBuildWebhook` and `CodeBuildManualWebhook` are Untested.** Deploy refuses to replace them.

A webhook starts a build when something happens in the repository of a project:

```ts [infra/build.ts]
import { CodeBuildWebhook } from "@notation/aws/resources/codebuild";

export const onPush = new CodeBuildWebhook("shop:on-push", {
  config: {
    ProjectName: tests.outputRef("Name"),
    FilterGroups: [
      [
        { type: "EVENT", pattern: "PUSH" },
        { type: "HEAD_REF", pattern: "^refs/heads/main$" },
      ],
    ],
  },
});
```

CodeBuild registers the webhook with the provider of the repository, so it needs access to it, such as a [source credential](#source-credential). A project has one webhook.

| Parameter                | Description                                                                                                   |
| :----------------------- | :------------------------------------------------------------------------------------------------------------ |
| `ProjectName`            | Required. Fixed                                                                                               |
| `FilterGroups`           | The events that start a build. All filters of one group have to match, and each group needs an `EVENT` filter |
| `BranchFilter`           | A regular expression for branches. AWS recommends `FilterGroups` instead                                      |
| `BuildType`              | `"BUILD"`, `"BUILD_BATCH"` or `"RUNNER_BUILDKITE_BUILD"`                                                      |
| `PullRequestBuildPolicy` | Whose pull requests need the comment of an approver before a build                                            |
| `ScopeConfiguration`     | For the webhook of a whole organization, enterprise or group. Fixed                                           |

**Without `FilterGroups`, every event starts a build**, and you pay for it. In a public repository, anyone can open a pull request, and its code then runs with the role of the project. Use the filter `ACTOR_ACCOUNT_ID` or `PullRequestBuildPolicy` to prevent this.

- Don't add a webhook to a project that CodePipeline also runs. Each commit then starts two builds, and you pay for both.
- AWS doesn't say what an update does to a setting that the request leaves out. So deploy sends the live value of each setting that your code doesn't have.
- You can remove `BranchFilter`. Deploy refuses to remove the other settings, because AWS doesn't say how. Set another value instead.
- If CodeBuild couldn't create the webhook, each deploy fails with its message. Fix the cause, delete the webhook in CodeBuild, and deploy again.
- Deploy fails if the project already has a webhook. After an interrupted create, check it in CodeBuild, and delete it only if it is yours.

The webhook has no outputs. Its secret stays in CodeBuild.

### Register the webhook yourself

With `CodeBuildManualWebhook`, CodeBuild doesn't register anything in GitHub. It returns the address and the secret for you to use there. Both are credentials, because the address contains a token:

```ts [infra/build.ts]
import { CodeBuildManualWebhook } from "@notation/aws/resources/codebuild";
import { SystemsManagerParameter } from "@notation/aws/resources/ssm";

export const hook = new CodeBuildManualWebhook("shop:hook", {
  config: {
    ProjectName: tests.outputRef("Name"),
    FilterGroups: [[{ type: "EVENT", pattern: "PUSH" }]],
  },
});

export const hookUrl = new SystemsManagerParameter("shop:hook-url", {
  config: {
    Name: "/shop/hook-url",
    Type: "SecureString",
    Value: hook.credentials.PayloadUrl,
  },
});

export const hookSecret = new SystemsManagerParameter("shop:hook-secret", {
  config: {
    Name: "/shop/hook-secret",
    Type: "SecureString",
    Value: hook.credentials.Secret,
  },
});
```

The parameters are those of `CodeBuildWebhook`. State never holds the address or the secret.

**If you add another resource that uses `Secret` in a later deploy, CodeBuild makes a new secret.** Set it in GitHub too, because CodeBuild refuses events with the old one. `PayloadUrl` doesn't change.

Destroying the webhook makes the address useless. Delete the webhook in GitHub yourself.

Both classes need the permissions `CreateWebhook`, `UpdateWebhook`, `DeleteWebhook` and `BatchGetProjects` of `codebuild`.

## Source credential

> **`CodeBuildSourceCredential` is Untested.** Deploy refuses to replace it.

A source credential gives CodeBuild access to the repositories of one provider:

```ts [infra/build.ts]
import { CodeBuildSourceCredential } from "@notation/aws/resources/codebuild";
import { sources } from "@notation/std/resources";

const token = new sources.Env("github-token", {
  config: { key: "CODEBUILD_GITHUB_TOKEN", track: "hmac" },
});

export const github = new CodeBuildSourceCredential("github", {
  config: {
    ServerType: "GITHUB",
    AuthType: "PERSONAL_ACCESS_TOKEN",
    Token: token.credentials.value,
  },
});
```

**All projects of the account in this region share it.** An account has one credential for each `ServerType` in a region, so declare it in only one app and stage. Deploy fails if there is one already, and never replaces it. Destroy removes the access of every project that uses it.

| `AuthType`                | Needs                                                                                         |
| :------------------------ | :-------------------------------------------------------------------------------------------- |
| `"PERSONAL_ACCESS_TOKEN"` | `Token`                                                                                       |
| `"BASIC_AUTH"`            | `Token` and `Username`, only for Bitbucket. For an API token, `Username` is the email address |
| `"CODECONNECTIONS"`       | `Resource`, the ARN of a connection                                                           |
| `"SECRETS_MANAGER"`       | `Resource`, the ARN of a secret that holds the token                                          |

Only the CodeBuild console can connect with OAuth.

`Token` must be a [credential](../../core/secrets.md), so that it never reaches the state. AWS never returns `Token` and `Username`, so deploy can't see a change of them outside Notation. `ServerType` is fixed.

CodeBuild needs the token for each change. If you change something else, deploy can ask you to change the version of the credential source too.

Deploy needs the permissions `ImportSourceCredentials`, `ListSourceCredentials` and `DeleteSourceCredentials` of `codebuild`.
