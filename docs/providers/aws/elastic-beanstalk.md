# AWS Elastic Beanstalk

Elastic Beanstalk runs web applications on servers that it manages for you. An application groups the versions of your code and the environments that run them.

> **These resources are Untested.** They only follow AWS's documentation. Try them on a stage without production data first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) one of them, even with `--override-loss-protection`. You can still destroy them.

| Class                                                              | Manages                                                    | Status       |
| :----------------------------------------------------------------- | :--------------------------------------------------------- | :----------- |
| [`ElasticBeanstalkApplication`](#application)                      | An application, and the rules that delete its old versions | **Untested** |
| [`ElasticBeanstalkApplicationVersion`](#application-version)       | A version of the code that environments can run            | **Untested** |
| [`ElasticBeanstalkEnvironment`](#environment)                      | The servers that run a version                             | **Untested** |
| [`ElasticBeanstalkConfigurationTemplate`](#configuration-template) | Saved settings for new environments                        | **Untested** |

Elastic Beanstalk is an [optional service](./overview.md#optional-services), so install its package first:

```sh [Terminal]
@pm.add("@notation/blueprints-aws-elastic-beanstalk")
```

Deploy refuses a change of a name, and fails if the name already exists. It doesn't set the tags of applications and versions.

## Application

```ts [infra/shop.ts]
import { ElasticBeanstalkApplication } from "@notation/aws/resources/elastic-beanstalk";

export const shop = new ElasticBeanstalkApplication("shop", {
  config: {
    ApplicationName: "shop",
    Description: "Web shop",
    ResourceLifecycleConfig: {
      ServiceRole: "arn:aws:iam::123456789012:role/beanstalk-service",
      VersionLifecycleConfig: {
        MaxCountRule: {
          Enabled: true,
          MaxCount: 50,
          DeleteSourceFromS3: false,
        },
        MaxAgeRule: {
          Enabled: false,
          MaxAgeInDays: 180,
          DeleteSourceFromS3: false,
        },
      },
    },
  },
});
```

`ResourceLifecycleConfig` is required. Its rules delete old versions each time a new version is created. With `DeleteSourceFromS3: true`, they also delete the code of these versions from S3. **If you declare your versions in Notation, leave both rules disabled**, because deploy creates a version again when it is missing.

Write both rules in full, as above. AWS might fill in the settings that you leave out, and deploy would then report a difference each time.

**Destroy deletes every version and saved configuration of the application**, also those made outside Notation. The code stays in S3. AWS refuses the deletion while an environment is running.

## Application version

Upload a ZIP or WAR file to S3 first. Then register it as a version:

```ts [infra/shop.ts]
import { ElasticBeanstalkApplicationVersion } from "@notation/aws/resources/elastic-beanstalk";

export const release = new ElasticBeanstalkApplicationVersion("shop-1.4.0", {
  config: {
    ApplicationName: shop.outputRef("ApplicationName"),
    VersionLabel: "1.4.0",
    SourceBundle: { S3Bucket: "shop-releases", S3Key: "shop-1.4.0.zip" },
    Process: true,
  },
});
```

| Parameter                         | Description                                                                                                                                        |
| :-------------------------------- | :------------------------------------------------------------------------------------------------------------------------------------------------- |
| `ApplicationName`, `VersionLabel` | Required                                                                                                                                           |
| `Description`                     | The only parameter that can change                                                                                                                 |
| `SourceBundle`                    | The `S3Bucket` and `S3Key` of the code                                                                                                             |
| `SourceBuildInformation`          | A commit in CodeCommit, or a file in S3, that CodeBuild builds                                                                                     |
| `BuildConfiguration`              | How CodeBuild builds the code. `Image` and `CodeBuildServiceRole` are required                                                                     |
| `ImageConfiguration`              | Either `Source` with the `Uri` of a container image, or `Build` to build an image from `SourceBundle`. Can't be combined with `BuildConfiguration` |
| `Process`                         | Checks the configuration files in the code when the version is created                                                                             |

- **No source** – If you set no source, AWS registers its sample application.
- **Waiting** – Deploy waits while AWS processes or builds the version, and fails if this fails.
- **New release** – Declare another version with a new ID and label. An [environment](#environment) runs it once its `VersionLabel` names it.
- **Destroy** – This removes the version and leaves the code in S3. AWS refuses it while an environment runs the version.

Deploy can't see whether the source of a version differs from your code.

## Environment

An environment is the servers that run a version:

```ts [infra/shop.ts]
import { ElasticBeanstalkEnvironment } from "@notation/aws/resources/elastic-beanstalk";

export const web = new ElasticBeanstalkEnvironment("shop-web", {
  config: {
    ApplicationName: shop.outputRef("ApplicationName"),
    EnvironmentName: "shop-web",
    SolutionStackName: "64bit Amazon Linux 2023 v6.4.0 running Node.js 22",
    VersionLabel: release.outputRef("VersionLabel"),
    OptionSettings: [
      {
        Namespace: "aws:autoscaling:launchconfiguration",
        OptionName: "IamInstanceProfile",
        Value: "aws-elasticbeanstalk-ec2-role",
      },
      {
        Namespace: "aws:elasticbeanstalk:application:environmentsecrets",
        OptionName: "DB_PASSWORD",
        Value: "arn:aws:secretsmanager:eu-west-1:123456789012:secret:db-AbCdEf",
      },
    ],
    Tags: { team: "shop" },
  },
});
```

You pay for the servers and the load balancer of an environment all the time. The outputs are `EnvironmentArn`, `CNAME` and `EndpointURL`.

**Destroy terminates the environment with its servers, their files and its load balancer. It can also delete a database** or any other resource that Elastic Beanstalk made for the environment. Such a database can come from the console, a configuration template or the `.ebextensions` folder of your code. Deploy doesn't check for one, so the question before a destroy always names it. Before you approve, set the deletion policy of the database to keep it, or take a snapshot.

| Parameter                                          | Description                                                                                          |
| :------------------------------------------------- | :--------------------------------------------------------------------------------------------------- |
| `ApplicationName`, `EnvironmentName`               | Required. Fixed. The name has 4 to 40 characters                                                     |
| `CNAMEPrefix`, `Tier`                              | The address, and whether it is a web server or a worker. Fixed                                       |
| `SolutionStackName`, `PlatformArn`, `TemplateName` | The platform, or a [configuration template](#configuration-template). `SolutionStackName` goes alone |
| `VersionLabel`                                     | The version to run. Without it, AWS runs its sample application                                      |
| `OptionSettings`                                   | Settings of the environment. See [Secrets in settings](#secrets-in-settings)                         |
| `OperationsRole`                                   | The ARN of the role with which AWS manages the environment                                           |
| `Description`, `Tags`                              | Without `Tags`, deploy leaves the tags alone                                                         |

- **Changes interrupt the app** – A new version or setting can restart or replace servers, depending on the deployment policy of the environment. Deploy changes the settings first and then the version, and waits until the environment is ready after each.
- **Health** – Deploy waits until the environment is ready, but doesn't check that your app works.
- **Failed changes** – Elastic Beanstalk can go back to the old version after a failure. Deploy then fails. Read the events of the environment in the console.
- **Platform updates** – Deploy changes the platform or the template only when your code changes. So it doesn't undo a managed platform update, and can't see one.
- **What you can't remove** – `Description`, `VersionLabel` and `TemplateName`. Set another value instead. You can replace `SolutionStackName` with `PlatformArn`, and the other way round.
- **Names** – Deploy fails if the name is taken. After an interrupted create, check the environment in the console, and terminate it only if it is yours.

### Secrets in settings

Notation stores settings in its [state](../../core/state.md) as text, so deploy refuses each `Namespace` whose options can hold secrets:

| Refused                                            | What to use instead                                                                            |
| :------------------------------------------------- | :--------------------------------------------------------------------------------------------- |
| `aws:elasticbeanstalk:application:environment`     | `aws:elasticbeanstalk:application:environmentsecrets`, with the ARN of a secret or a parameter |
| `aws:elasticbeanstalk:container:*`, `customoption` | Files in `.ebextensions` in your code                                                          |
| `aws:rds:*`                                        | A [database of its own](./rds.md). One inside an environment is deleted with it                |
| `aws:cloudformation:*`, and others                 | Files in `.ebextensions` in your code                                                          |

It accepts the namespaces that start with `aws:autoscaling:`, `aws:ec2:`, `aws:elb:`, `aws:elbv2:` and, except for those above, `aws:elasticbeanstalk:`. Don't put a secret in one of these either.

Deploy only reads, changes and removes the options that are in your code. So you can set environment properties in the console, and deploy neither changes nor stores them.

## Configuration template

A configuration template saves settings for new environments:

```ts [infra/shop.ts]
import { ElasticBeanstalkConfigurationTemplate } from "@notation/aws/resources/elastic-beanstalk";

export const small = new ElasticBeanstalkConfigurationTemplate("shop-small", {
  config: {
    ApplicationName: shop.outputRef("ApplicationName"),
    TemplateName: "small",
    SolutionStackName: "64bit Amazon Linux 2023 v6.4.0 running Node.js 22",
    OptionSettings: [
      { Namespace: "aws:autoscaling:asg", OptionName: "MaxSize", Value: "2" },
    ],
  },
});
```

It needs at least one of `SolutionStackName`, `PlatformArn`, `SourceConfiguration`, which is another template, and `EnvironmentId`, which is an environment to copy. These can't change, and neither can the names. `SolutionStackName` and `PlatformArn` don't go together.

`Description`, `OptionSettings` and `Tags` can change. [Secrets in settings](#secrets-in-settings) applies here too. **With `EnvironmentId`, AWS can also copy environment properties with secrets into the template.** Deploy doesn't read them.

A change of the template doesn't change the environments that were made with it. Destroy deletes the saved settings, and keeps these environments.

## Permissions

Deploy needs these permissions of `elasticbeanstalk`:

- For an application, `CreateApplication`, `DescribeApplications`, `UpdateApplication`, `UpdateApplicationResourceLifecycle` and `DeleteApplication`
- For a version, `CreateApplicationVersion`, `DescribeApplicationVersions`, `UpdateApplicationVersion` and `DeleteApplicationVersion`
- For an environment, `CreateEnvironment`, `DescribeEnvironments`, `DescribeConfigurationSettings`, `UpdateEnvironment`, `AssociateEnvironmentOperationsRole`, `DisassociateEnvironmentOperationsRole` and `TerminateEnvironment`
- For a configuration template, `CreateConfigurationTemplate`, `DescribeApplications`, `DescribeConfigurationSettings`, `UpdateConfigurationTemplate` and `DeleteConfigurationTemplate`
- For tags, `AddTags`, `RemoveTags`, `ListTagsForResource` and `UpdateTagsForResource`

Elastic Beanstalk also uses the permissions of the one who deploys to create and delete the servers, load balancers and other parts of an environment. See AWS's managed policy `AdministratorAccess-AWSElasticBeanstalk`.

Deploy also needs `iam:PassRole` for each role that you set, and `s3:Get*` on the code if its bucket isn't the one that Elastic Beanstalk manages.
