# AWS Config

AWS Config records how your resources are configured, and checks them against rules. A recorder says what to record. A delivery channel sends the records to an S3 bucket and starts the recorder. Rules check the recorded resources, and a conformance pack deploys many rules together. A remediation repairs the resources that break a rule. An aggregator collects the data of many accounts and regions. Other resources let another account collect the data, and connect AWS Config to Azure or Google Cloud.

> **These resources are Untested.** They only follow AWS's documentation. Try them on a stage without production data or traffic first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) one of them, even with `--override-loss-protection`. You can still destroy them.

| Class                                                              | Manages                                              | Status       |
| :----------------------------------------------------------------- | :--------------------------------------------------- | :----------- |
| [`AWSConfigConfigurationRecorder`](#recorder-and-delivery-channel) | What AWS Config records                              | **Untested** |
| [`AWSConfigDeliveryChannel`](#recorder-and-delivery-channel)       | Where the records go, and whether AWS Config records | **Untested** |
| [`AWSConfigConfigRule`](#rule)                                     | A check of your resources                            | **Untested** |
| [`AWSConfigRemediationConfiguration`](#remediation)                | The repair of resources that break a rule            | **Untested** |
| [`AWSConfigConformancePack`](#conformance-pack)                    | A set of rules and remediations                      | **Untested** |
| [`AWSConfigConfigurationAggregator`](#aggregator)                  | The data of many accounts and regions in one place   | **Untested** |
| [`AWSConfigAggregationAuthorization`](#aggregation-authorization)  | Permission for another account to collect your data  | **Untested** |
| [`AWSConfigConnector`](#connector)                                 | A connection to Azure or Google Cloud                | **Untested** |

AWS Config is an [optional service](./overview.md#optional-services), so install its package first:

```sh [Terminal]
@pm.add("@notation/blueprints-aws-config-service")
```

Import the classes from the path of the service, `@notation/aws/resources/config-service`.

`Tags` is an object, such as `{ team: "shop" }`. Deploy removes a tag that isn't in your code.

## Recorder and delivery channel

`AWSConfigConfigurationRecorder` is **Untested**, and so is `AWSConfigDeliveryChannel`. Deploy never replaces them. AWS Config needs both before it can record:

```ts [infra/audit.ts]
import {
  AWSConfigConfigurationRecorder,
  AWSConfigDeliveryChannel,
} from "@notation/aws/resources/config-service";

export const recorder = new AWSConfigConfigurationRecorder("config:recorder", {
  config: {
    ConfigurationRecorderName: "default",
    RoleARN: "arn:aws:iam::123456789012:role/config-recorder",
    RecordingGroup: {
      allSupported: false,
      resourceTypes: ["AWS::S3::Bucket", "AWS::IAM::Role"],
      recordingStrategy: { useOnly: "INCLUSION_BY_RESOURCE_TYPES" },
    },
    RecordingMode: { recordingFrequency: "CONTINUOUS" },
  },
});

export const channel = new AWSConfigDeliveryChannel("config:channel", {
  config: {
    DeliveryChannelName: "default",
    ConfigurationRecorderName: recorder.outputRef("ConfigurationRecorderName"), // ← deploy starts this recorder
    S3BucketName: "shop-config-history",
    ConfigSnapshotDeliveryProperties: { deliveryFrequency: "TwentyFour_Hours" },
  },
});
```

**The recorder alone records nothing.** AWS Config can only start it once a channel exists, so `Recording` belongs to the channel. It is `true` unless you set it. Deploy starts the recorder and waits until AWS Config reports that it records. If someone stops the recorder, the next deploy starts it again.

**A region of an account can have one recorder of its own and one channel.** Deploy refuses an existing recorder or channel with the name. If someone else creates it during the deploy, AWS Config overwrites it without an error. AWS refuses a second one with another name.

| Parameter of the recorder   | Description                                                                                               |
| :-------------------------- | :-------------------------------------------------------------------------------------------------------- |
| `ConfigurationRecorderName` | Required. Can't change                                                                                    |
| `RoleARN`                   | Required. The role with which AWS Config reads your resources                                             |
| `RecordingGroup`            | What to record. Without it, AWS Config records all types except for IAM users, groups, roles and policies |
| `RecordingMode`             | `recordingFrequency`, and one entry in `recordingModeOverrides` for types with another frequency          |
| `Tags`                      | The tags as an object                                                                                     |

| Parameter of the channel                           | Description                                                                                                       |
| :------------------------------------------------- | :---------------------------------------------------------------------------------------------------------------- |
| `DeliveryChannelName`, `ConfigurationRecorderName` | Required. Can't change                                                                                            |
| `S3BucketName`                                     | Required. Its policy must let AWS Config write. A bucket with S3 Object Lock and a default retention doesn't work |
| `S3KeyPrefix`, `S3KmsKeyArn`                       | The start of the key of each file, and the KMS key that encrypts it                                               |
| `SnsTopicARN`                                      | The topic that hears of each change                                                                               |
| `ConfigSnapshotDeliveryProperties`                 | `deliveryFrequency`, how often to deliver a snapshot of all resources                                             |
| `Recording`                                        | Default `true`                                                                                                    |

What an update does to a setting that it leaves out is: Not known. Deploy therefore refuses to remove an optional setting other than `Tags` and `Recording`, and sends back the live value of each one that your code doesn't have.

When you remove the channel, deploy first stops the recorder, because AWS refuses the delete while it runs. The files in the bucket stay. When you remove the recorder, AWS Config stops recording, but keeps the history that it recorded.

Notation doesn't manage the recorders that AWS services make for themselves, or the recorders of a [connector](#connector).

## Rule

`AWSConfigConfigRule` is **Untested**, and deploy never replaces it, because its evaluation results would be lost. This rule checks that a bucket doesn't allow public reads:

```ts [infra/audit.ts]
import { AWSConfigConfigRule } from "@notation/aws/resources/config-service";

export const privateBuckets = new AWSConfigConfigRule(
  "config:private-buckets",
  {
    config: {
      ConfigRuleName: "private-buckets",
      Source: {
        Owner: "AWS",
        SourceIdentifier: "S3_BUCKET_PUBLIC_READ_PROHIBITED",
      },
      Scope: { ComplianceResourceTypes: ["AWS::S3::Bucket"] },
    },
  },
);
privateBuckets.dependOn(recorder); // ← AWS refuses a rule without a recorder
```

| `Source.Owner`    | What evaluates the resources                                                              |
| :---------------- | :---------------------------------------------------------------------------------------- |
| `"AWS"`           | The managed rule in `SourceIdentifier`                                                    |
| `"CUSTOM_LAMBDA"` | The function whose ARN is in `SourceIdentifier`. AWS Config needs permission to invoke it |
| `"CUSTOM_POLICY"` | The Guard policy in `CustomPolicyDetails`                                                 |

The other parameters are `Description`, `InputParameters`, `MaximumExecutionFrequency`, `EvaluationModes` and `Tags`. `ConfigRuleName` can't change.

**Don't put a secret in `InputParameters` or `PolicyText`.** AWS returns both as plain text, and Notation saves them in its state. Deploy refuses a credential of another resource there, but it can't recognise a secret that you type into the text. Let the function of the rule read the secret from Secrets Manager.

- What an update does to a setting that it leaves out is: Not known. Deploy therefore refuses to remove an optional setting other than `Tags`. It sends back the live value of each one that your code doesn't have.
- `RuleEvaluationVisibility` isn't available, because AWS doesn't say whether it can change.
- AWS refuses to delete a rule that has a [remediation](#remediation). Deploy deletes one that refers to the rule with `outputRef` first. Delete any other one yourself.
- Deploy refuses a rule that already exists. If someone else creates it during the deploy, AWS Config overwrites it.

**When you remove the rule, AWS Config deletes its evaluation results.** Deploy waits until the rule is gone. If AWS Config takes longer than deploy waits, run the command again and it goes on.

## Remediation

`AWSConfigRemediationConfiguration` is **Untested**, and deploy never replaces it. It names an Automation document of AWS Systems Manager that repairs a resource. This one blocks public reads of each bucket that breaks the rule above:

```ts [infra/audit.ts]
import { AWSConfigRemediationConfiguration } from "@notation/aws/resources/config-service";

export const blockReads = new AWSConfigRemediationConfiguration(
  "config:block-reads",
  {
    config: {
      ConfigRuleName: privateBuckets.outputRef("ConfigRuleName"),
      TargetType: "SSM_DOCUMENT",
      TargetId: "AWS-DisableS3BucketPublicReadWrite",
      Parameters: {
        S3BucketName: { ResourceValue: { Value: "RESOURCE_ID" } }, // ← the bucket that breaks the rule
        AutomationAssumeRole: {
          StaticValue: {
            Values: ["arn:aws:iam::123456789012:role/config-remediation"],
          },
        },
      },
      Automatic: true,
      MaximumAutomaticAttempts: 3,
      RetryAttemptSeconds: 600,
    },
  },
);
```

**With `Automatic: true`, AWS Config changes your resources by itself.** It works from snapshots, so it can also repair a resource that no longer breaks the rule. Try the document by hand first. An automatic repair needs a role in `AutomationAssumeRole`.

**Don't put a secret in `Parameters`.** AWS returns them as plain text, and Notation saves them in its state. Deploy refuses a credential of another resource there, but it can't recognise a secret that you type into the text. Let the document read the secret from Secrets Manager.

- The other optional parameters are `TargetVersion`, `ResourceType` and `ExecutionControls`. `ConfigRuleName` and `ResourceType` can't change.
- What an update does to a setting that it leaves out is: Not known. Deploy therefore refuses to remove an optional setting, and sends back the live value of each one that your code doesn't have.
- AWS Config doesn't accept a remediation for a rule that a conformance pack, Security Hub or an organization made.
- After a change of the document that isn't compatible with the old version, AWS Config needs the remediation again. Set another `TargetVersion`, so that deploy sends it.
- Deploy refuses a remediation that already exists. If someone else creates it during the deploy, AWS Config overwrites it.

While a repair runs, AWS Config refuses to delete the remediation. Deploy then tries again. If it gives up, wait for the repair or stop it in Systems Manager, and run the command again.

## Conformance pack

`AWSConfigConformancePack` is **Untested**, and deploy never replaces it. A pack deploys the rules and remediations of a template:

```ts [infra/audit.ts]
import { AWSConfigConformancePack } from "@notation/aws/resources/config-service";

export const buckets = new AWSConfigConformancePack("config:buckets", {
  config: {
    ConformancePackName: "shop-buckets",
    TemplateBody: `
Resources:
  Versioned:
    Type: AWS::Config::ConfigRule
    Properties:
      ConfigRuleName: bucket-versioning
      Source:
        Owner: AWS
        SourceIdentifier: S3_BUCKET_VERSIONING_ENABLED
`,
  },
});
buckets.dependOn(recorder);
```

Set exactly one of these sources:

| Parameter                    | Where the rules come from                                                                                         |
| :--------------------------- | :---------------------------------------------------------------------------------------------------------------- |
| `TemplateBody`               | The YAML in your code, up to 51,200 bytes                                                                         |
| `TemplateS3Uri`              | A file in S3, such as `s3://shop-packs/buckets.yaml`                                                              |
| `TemplateSSMDocumentDetails` | A document of AWS Systems Manager                                                                                 |
| `Source`                     | The identifier of a managed pack of AWS. It can't change, and a pack can't change between `Source` and a template |

The optional parameters are `DeliveryS3Bucket`, `DeliveryS3KeyPrefix`, `ConformancePackInputParameters`, `Scope` and `Tags`. `ConformancePackName` can't change.

**A new template can delete rules.** AWS Config removes the rules that the new template doesn't have, with their evaluation results. Deploy doesn't warn about this.

**Don't put a secret in the template or in `ConformancePackInputParameters`.** Notation saves both in its state as plain text. Deploy refuses a credential of another resource there, but it can't recognise a secret that you type into the text.

- Deploy waits for the pack, and fails with the reason if AWS Config can't deploy it. The pack stays in the state, and the next deploy sends the template again.
- AWS Config doesn't return `TemplateBody` and `TemplateS3Uri`. Deploy can't see that someone changed the template, or that the file in S3 changed. Use another file name to deploy a new version.
- What an update does to a setting that it leaves out is: Not known. Deploy therefore refuses to remove `DeliveryS3Bucket`, `DeliveryS3KeyPrefix`, `ConformancePackInputParameters` and `Scope`, and sends back the live value of each one that your code doesn't have. To clear the input parameters, set an empty list.
- AWS Config deploys the pack with the role `AWSServiceRoleForConfigConforms`, and creates the role if it doesn't exist. **The pack can therefore create rules that your own permissions don't allow.**
- Deploy refuses a pack that already exists. If someone else creates it during the deploy, AWS Config overwrites it.

**When you remove the pack, AWS Config deletes its rules, remediations and evaluation results.** Deploy waits until they are gone.

## Aggregator

`AWSConfigConfigurationAggregator` is **Untested**, and deploy never replaces it. It collects the data of AWS Config from other accounts and regions:

```ts [infra/audit.ts]
import { AWSConfigConfigurationAggregator } from "@notation/aws/resources/config-service";

export const everything = new AWSConfigConfigurationAggregator(
  "config:everything",
  {
    config: {
      ConfigurationAggregatorName: "everything",
      AccountAggregationSources: [
        {
          AccountIds: ["123456789012"],
          AwsRegions: ["eu-west-1", "us-east-1"],
        },
      ],
    },
  },
);
```

Each source account needs AWS Config in each region, and an [authorization](#aggregation-authorization) for your account. To collect from all accounts of an organization, set `OrganizationAggregationSource` with a `RoleArn` in place of `AccountAggregationSources`. In both, set `AwsRegions`, or `AllAwsRegions: true`.

- `AggregatorFilters` limits the data to some types of resources or to the recorders of some AWS services.
- `ConfigurationAggregatorName` can't change.
- What an update does to a setting that it leaves out is: Not known. Deploy therefore refuses to remove `AccountAggregationSources`, `OrganizationAggregationSource` and `AggregatorFilters`, and sends back the live value of each one that your code doesn't have. To change between accounts and an organization, declare another aggregator.
- Deploy doesn't wait for the data, and doesn't show whether a source fails. Look at the aggregator in the AWS console.
- Deploy refuses an aggregator that already exists. If someone else creates it during the deploy, AWS Config overwrites it.

**When you remove the aggregator, or an account from it, the data that it collected is lost there.** The source accounts keep their own data.

## Aggregation authorization

This lets an aggregator of the account `123456789012` in Ireland collect data from your account and region:

```ts [infra/audit.ts]
import { AWSConfigAggregationAuthorization } from "@notation/aws/resources/config-service";

export const audit = new AWSConfigAggregationAuthorization("config:audit", {
  config: {
    AuthorizedAccountId: "123456789012",
    AuthorizedAwsRegion: "eu-west-1",
  },
});
```

Only `Tags` can change. Deploy refuses an authorization that already exists. AWS keeps an existing one without an error, so if someone else creates the same authorization during the deploy, deploy takes it over.

Destroy takes the permission away from the other account.

## Connector

```ts [infra/azure.ts]
import { AWSConfigConnector } from "@notation/aws/resources/config-service";

export const azure = new AWSConfigConnector("config:azure", {
  config: {
    ConnectorConfiguration: {
      azure: {
        tenantIdentifier: "11111111-2222-3333-4444-555555555555",
        clientIdentifier: "66666666-7777-8888-9999-000000000000",
      },
    },
  },
});
```

For Google Cloud, set `gcp` with `serviceAccountEmail`, `workloadIdentityPoolProvider` and, for a project in an organization, `gcpOrganizationId`.

**AWS can't change a connector.** Only `Tags` can change. To use another configuration, declare a connector with a new resource ID. Deploy only checks that the connector exists, and can't see whether its configuration differs from your code. AWS refuses a second connector with the same configuration.

Delete the configuration recorders of a connector before you destroy it.

The first connector also creates the service-linked role `AWSServiceRoleForConfigThirdParty`.

## Permissions

| Resource                                            | Permissions of `config`                                                                                                                                                                                                               |
| :-------------------------------------------------- | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Recorder                                            | `PutConfigurationRecorder`, `DescribeConfigurationRecorders`, `DeleteConfigurationRecorder`, and `iam:PassRole` for the role                                                                                                          |
| Delivery channel                                    | `PutDeliveryChannel`, `DescribeDeliveryChannels`, `DeleteDeliveryChannel`, `DescribeConfigurationRecorderStatus`, `StartConfigurationRecorder`, `StopConfigurationRecorder`                                                           |
| Rule                                                | `PutConfigRule`, `DescribeConfigRules`, `GetCustomRulePolicy`, `DeleteConfigRule`                                                                                                                                                     |
| Remediation                                         | `PutRemediationConfigurations`, `DescribeRemediationConfigurations`, `DeleteRemediationConfiguration`, and `iam:PassRole` for the role in `AutomationAssumeRole`                                                                      |
| Conformance pack                                    | `PutConformancePack`, `DescribeConformancePacks`, `DescribeConformancePackStatus`, `DeleteConformancePack`, and `iam:CreateServiceLinkedRole` for the first one. A template in S3 or Systems Manager also needs permission to read it |
| Aggregator                                          | `PutConfigurationAggregator`, `DescribeConfigurationAggregators`, `DeleteConfigurationAggregator`, and `iam:PassRole` for the role of an organization                                                                                 |
| Aggregation authorization                           | `PutAggregationAuthorization`, `DescribeAggregationAuthorizations`, `DeleteAggregationAuthorization`                                                                                                                                  |
| Connector                                           | `PutConnector`, `GetConnector`, `DeleteConnector`, and `iam:CreateServiceLinkedRole` for the first one                                                                                                                                |
| All except the delivery channel and the remediation | `ListTagsForResource`, `TagResource`, `UntagResource`                                                                                                                                                                                 |
