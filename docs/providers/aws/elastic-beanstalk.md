# AWS Elastic Beanstalk

Elastic Beanstalk runs web applications on servers that it manages for you. An application groups the versions of your code and the environments that run them.

> **These resources are Untested.** They only follow AWS's documentation. Try them on a stage without production data first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) one of them, even with `--override-loss-protection`. You can still destroy them.

| Class | Manages | Status |
| :--- | :--- | :--- |
| [`ElasticBeanstalkApplication`](#application) | An application, and the rules that delete its old versions | **Untested** |
| [`ElasticBeanstalkApplicationVersion`](#application-version) | A version of the code that environments can run | **Untested** |

Elastic Beanstalk is an [optional service](./overview.md#optional-services), so install its package first:

```sh [Terminal]
@pm.add("@notation/blueprints-aws-elastic-beanstalk")
```

Notation doesn't manage environments or saved configurations, and doesn't set the tags of these resources. Deploy refuses a change of a name, and fails if the name already exists.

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
        MaxCountRule: { Enabled: true, MaxCount: 50, DeleteSourceFromS3: false },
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

| Parameter | Description |
| :--- | :--- |
| `ApplicationName`, `VersionLabel` | Required |
| `Description` | The only parameter that can change |
| `SourceBundle` | The `S3Bucket` and `S3Key` of the code |
| `SourceBuildInformation` | A commit in CodeCommit, or a file in S3, that CodeBuild builds |
| `BuildConfiguration` | How CodeBuild builds the code. `Image` and `CodeBuildServiceRole` are required |
| `ImageConfiguration` | Either `Source` with the `Uri` of a container image, or `Build` to build an image from `SourceBundle`. Can't be combined with `BuildConfiguration` |
| `Process` | Checks the configuration files in the code when the version is created |

- **No source** – If you set no source, AWS registers its sample application.
- **Waiting** – Deploy waits while AWS processes or builds the version, and fails if this fails.
- **New release** – Declare another version with a new ID and label. An environment runs it only after you deploy it there.
- **Destroy** – This removes the version and leaves the code in S3. AWS refuses it while an environment runs the version.

Deploy can't see whether the source of a version differs from your code.

## Permissions

Deploy needs these permissions of `elasticbeanstalk`:

- For an application, `CreateApplication`, `DescribeApplications`, `UpdateApplication`, `UpdateApplicationResourceLifecycle` and `DeleteApplication`
- For a version, `CreateApplicationVersion`, `DescribeApplicationVersions`, `UpdateApplicationVersion` and `DeleteApplicationVersion`

It also needs `iam:PassRole` for each role that you set, and `s3:Get*` on the code if its bucket isn't the one that Elastic Beanstalk manages.
