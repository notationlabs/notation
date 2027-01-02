# AWS IoT Core

AWS IoT Core connects devices to AWS over MQTT and HTTPS. These resources manage how the devices sign in, which jobs and files they can get, and what AWS IoT checks about them.

> **These resources are Untested.** They only follow AWS's documentation. Try them on a stage without production devices first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) one of them, even with `--override-loss-protection`. You can still destroy them.

| Class | Manages | Status |
| :--- | :--- | :--- |
| [`IoTRoleAlias`](#role-alias) | A name that devices use to get the credentials of an IAM role | **Untested** |
| [`IoTAuthorizer`](#authorizer) | A Lambda function that decides which devices can connect | **Untested** |
| [`IoTCertificateProvider`](#certificate-provider) | A Lambda function that signs the certificates of new devices | **Untested** |
| [`IoTPolicyVersion`](#policy-version) | A version of an IoT policy | **Untested** |
| [`IoTPolicyAttachment`](#policy-attachment) | The policy of a certificate, thing group or Cognito identity | **Untested** |
| [`IoTThingGroupMembership`](#thing-group-membership) | A thing in a thing group | **Untested** |
| [`IoTDomainConfiguration`](#domain-configuration) | An endpoint that devices connect to | **Untested** |
| [`IoTProvisioningTemplate`](#provisioning-template) | A template that registers new devices | **Untested** |
| [`IoTProvisioningTemplateVersion`](#provisioning-template-version) | A version of a template that registers new devices | **Untested** |
| [`IoTJobTemplate`](#job-template) | The settings of jobs that run on devices | **Untested** |
| [`IoTCommand`](#command) | An instruction that you can send to a device | **Untested** |
| [`IoTPackageVersion`](#package-version) | A version of the software on your devices | **Untested** |
| [`IoTStream`](#stream) | Files in S3 that devices download over MQTT | **Untested** |
| [`IoTFleetMetric`](#fleet-metric) | A CloudWatch metric about many devices | **Untested** |
| [`IoTScheduledAudit`](#scheduled-audit) | When Device Defender checks your settings | **Untested** |
| [`IoTAuditSuppression`](#audit-suppression) | A finding that audits leave out | **Untested** |
| [`IoTMitigationAction`](#mitigation-action) | What to do about a finding | **Untested** |
| [`IoTCustomMetric`](#custom-metric-and-dimension) | A metric that your devices report to Device Defender | **Untested** |
| [`IoTDimension`](#custom-metric-and-dimension) | The MQTT topics that a Device Defender metric counts | **Untested** |
| [`IoTSecurityProfile`](#security-profile) | The normal behaviour of devices | **Untested** |
| [`IoTSecurityProfileAttachment`](#security-profile-attachment) | The things that a security profile watches | **Untested** |

AWS IoT is an [optional service](./overview.md#optional-services), so install its package first:

```sh [Terminal]
@pm.add("@notation/blueprints-aws-iot")
```

Notation doesn't manage things, thing groups, billing groups, certificates, CA certificates, policies or software packages. Create them outside Notation and use their names in your code.

## What the resources have in common

Import the classes from the path of the service, `@notation/aws/resources/iot`.

- **Names are fixed.** Deploy refuses a change of a name, and fails if the name already exists in the account and region.
- **Descriptions and some other settings are required.** AWS doesn't document whether an update that leaves out a setting also clears it.
- **`Tags` is an object**, such as `{ team: "fleet" }`. Deploy removes a tag that isn't in your code. Policy versions, provisioning template versions, audit suppressions, attachments and thing group memberships have no tags.
- **Roles and Lambda functions are set by ARN.** Deploy doesn't check that AWS IoT can use them. A Lambda function needs a permission that lets `iot.amazonaws.com` invoke it.

## Role alias

Devices that sign in with a certificate can get temporary AWS credentials. They ask for them with the name of a role alias, so you can change the role without an update of the devices:

```ts [infra/iot.ts]
import { deployment } from "@notation/core";
import { IoTRoleAlias } from "@notation/aws/resources/iot";

const { app, stage } = deployment();

export const uploads = new IoTRoleAlias("iot:uploads", {
  config: {
    RoleAlias: `${app}--${stage}--uploads`,
    RoleArn: "arn:aws:iam::123456789012:role/sensor-uploads",
    CredentialDurationSeconds: 3600,
  },
});
```

`CredentialDurationSeconds` is from 900 to 43,200, and can't be longer than the maximum session duration of the role. After a delete, devices can no longer get credentials with this alias.

## Authorizer

A custom authorizer is a Lambda function that AWS IoT calls when a device connects with a token:

```ts [infra/iot.ts]
import { IoTAuthorizer } from "@notation/aws/resources/iot";

export const sensors = new IoTAuthorizer("iot:sensors", {
  config: {
    AuthorizerName: `${app}--${stage}--sensors`,
    AuthorizerFunctionArn:
      "arn:aws:lambda:eu-west-1:123456789012:function:authorize-sensor",
    TokenKeyName: "sensor-token",
    TokenSigningPublicKeys: { current: "<public key in PEM format>" },
    Status: "ACTIVE",
    EnableCachingForHttp: false,
  },
});
```

`TokenKeyName` and `TokenSigningPublicKeys` are required, so use this resource for authorizers that check the signature of the token. `SigningDisabled` can't change after the create.

**Check the keys in AWS after you remove one from your code.** AWS doesn't document whether an update removes a key that the request leaves out. If each deploy plans the same change, AWS kept the key.

If AWS IoT refuses to delete an authorizer, first deploy it with `Status: "INACTIVE"`, and remove it from the domain configurations that use it.

## Certificate provider

A certificate provider is a Lambda function that signs the certificates of new devices, in place of AWS IoT:

```ts [infra/iot.ts]
import { IoTCertificateProvider } from "@notation/aws/resources/iot";

export const ownCa = new IoTCertificateProvider("iot:own-ca", {
  config: {
    CertificateProviderName: `${app}--${stage}--own-ca`,
    LambdaFunctionArn:
      "arn:aws:lambda:eu-west-1:123456789012:function:sign-certificate",
    AccountDefaultForOperations: ["CreateCertificateFromCsr"],
  },
});
```

**A certificate provider applies to the whole account in this region**, so declare it in only one stage. It can take several minutes until fleet provisioning uses it. After a delete, AWS IoT signs the certificates again.

## Policy version

This adds a version to an IoT policy that already exists:

```ts [infra/iot.ts]
import { IoTPolicyVersion } from "@notation/aws/resources/iot";

export const readOnly = new IoTPolicyVersion("iot:sensor-policy:read-only", {
  config: {
    PolicyName: "sensor",
    PolicyDocument: JSON.stringify({
      Version: "2012-10-17",
      Statement: [
        {
          Effect: "Allow",
          Action: "iot:Subscribe",
          Resource: "arn:aws:iot:eu-west-1:123456789012:topicfilter/news",
        },
      ],
    }),
  },
});
```

**Deploy never makes the new version the default**, so devices keep the permissions that they have. Make it the default in the AWS console or with the AWS CLI. The output `PolicyVersionId` is the number of the version.

A version can't change. To change the policy, declare another version with a new resource ID. A policy can have 5 versions. AWS IoT refuses to delete the default version, so choose another default before you remove it from your code.

Deploy only checks that the version still exists. It doesn't compare the document.

## Policy attachment

This gives the permissions of a policy to the devices in a thing group:

```ts [infra/iot.ts]
import { IoTPolicyAttachment } from "@notation/aws/resources/iot";

export const sensorPolicy = new IoTPolicyAttachment("iot:sensor-policy", {
  config: {
    PolicyName: "sensor",
    Target: "arn:aws:iot:eu-west-1:123456789012:thinggroup/sensors",
  },
});
```

`Target` is the ARN of a certificate or thing group, or the ID of a Cognito identity. A certificate or Cognito identity can have 10 policies. Neither parameter can change.

**The devices lose these permissions when you destroy the attachment.** AWS IoT can then need five minutes until it lets you delete the policy.

Deploy refuses an attachment that already exists. If someone else attaches the policy between that check and the create, deploy takes the attachment over, and destroy later removes it.

## Thing group membership

This puts a thing into a static thing group:

```ts [infra/iot.ts]
import { IoTThingGroupMembership } from "@notation/aws/resources/iot";

export const gateSensor = new IoTThingGroupMembership("iot:gate-sensor", {
  config: { ThingGroupName: "sensors", ThingName: "gate-sensor" },
});
```

Nothing can change after the create. A thing can be in 10 groups, but not in two groups of the same hierarchy. Leave out `ThingGroupArn` and `ThingArn`, because the names already say which group and thing you mean.

**`OverrideDynamicGroups: true` can remove the thing from a dynamic group** if it is already in 10 groups.

Deploy refuses a membership that already exists. If someone else adds the thing between that check and the create, deploy takes the membership over, and destroy later removes the thing from the group.

## Domain configuration

A domain configuration is an endpoint with its own settings. This one is for devices that use the custom [authorizer](#authorizer):

```ts [infra/iot.ts]
import { IoTDomainConfiguration } from "@notation/aws/resources/iot";

export const tokenEndpoint = new IoTDomainConfiguration("iot:token-endpoint", {
  config: {
    DomainConfigurationName: `${app}--${stage}--token`,
    ServiceType: "DATA",
    AuthorizerConfig: {
      defaultAuthorizerName: sensors.outputRef("AuthorizerName"),
      allowAuthorizerOverride: false,
    },
  },
});
```

For your own domain, set `DomainName` and the ARN of its ACM certificate in `ServerCertificateArns`. You can't change these two, `ServiceType` or `ValidationCertificateArn` later, and deploy doesn't notice if they differ from your code.

`AuthorizerConfig`, `TlsConfig`, `ServerCertificateConfig`, `AuthenticationType`, `ApplicationProtocol` and `ClientCertificateConfig` can change, but deploy refuses to remove one after you set it.

**Devices can no longer connect to the endpoint after a delete.** Deploy doesn't manage whether the configuration is enabled. If AWS IoT refuses to delete it, disable it in AWS first.

## Provisioning template

A provisioning template says what AWS IoT creates when a new device registers:

```ts [infra/iot.ts]
import { IoTProvisioningTemplate } from "@notation/aws/resources/iot";

export const sensorTemplate = new IoTProvisioningTemplate("iot:template", {
  config: {
    TemplateName: "sensor",
    Description: "Registers a sensor",
    TemplateBody: JSON.stringify({
      Parameters: { SerialNumber: { Type: "String" } },
      Resources: {
        thing: {
          Type: "AWS::IoT::Thing",
          Properties: { ThingName: { Ref: "SerialNumber" } },
        },
      },
    }),
    Enabled: true,
    ProvisioningRoleArn: "arn:aws:iam::123456789012:role/iot-provisioning",
  },
});
```

**`TemplateBody` is the first version and can't change.** For another body, add a [version](#provisioning-template-version) and make it the default. Deploy doesn't notice which version is the default.

`PreProvisioningHook` names a Lambda function that checks each device first. Deploy refuses to remove the hook after you set it. `Type` can't change. After a delete, new devices can't register with the template, and registered devices stay.

## Provisioning template version

This adds a version to a template that already exists:

```ts [infra/iot.ts]
import { IoTProvisioningTemplateVersion } from "@notation/aws/resources/iot";

export const template = new IoTProvisioningTemplateVersion("iot:template:2", {
  config: {
    TemplateName: "sensor",
    TemplateBody: JSON.stringify({
      Parameters: { SerialNumber: { Type: "String" } },
      Resources: {
        thing: {
          Type: "AWS::IoT::Thing",
          Properties: { ThingName: { Ref: "SerialNumber" } },
        },
      },
    }),
  },
});
```

It works like a policy version. Deploy doesn't make it the default, its body can't change, and a template can have 5 versions. The output `VersionId` is its number.

## Job template

A job sends a JSON document with instructions to devices. A job template stores the document and the settings of the rollout:

```ts [infra/iot.ts]
import { IoTJobTemplate } from "@notation/aws/resources/iot";

export const restart = new IoTJobTemplate("iot:restart", {
  config: {
    JobTemplateId: `${app}--${stage}--restart`,
    Description: "Restart the sensor",
    Document: JSON.stringify({ operation: "restart" }),
    JobExecutionsRolloutConfig: { maximumPerMinute: 50 },
    TimeoutConfig: { inProgressTimeoutInMinutes: 10 },
  },
});
```

Set the instructions with `Document`, with `DocumentSource` (a link to S3), or with `JobArn` to copy an existing job. The other settings are `PresignedUrlConfig`, `AbortConfig`, `JobExecutionsRetryConfig`, `MaintenanceWindows` and `DestinationPackageVersions`.

**Only `Tags` can change.** For other changes, declare a template with a new resource ID and `JobTemplateId`. Deploy doesn't notice if the live template differs from your code.

## Command

A command is an instruction that you can send to a device at any time:

```ts [infra/iot.ts]
import { IoTCommand } from "@notation/aws/resources/iot";

export const unlock = new IoTCommand("iot:unlock", {
  config: {
    CommandId: `${app}--${stage}--unlock`,
    Namespace: "AWS-IoT",
    DisplayName: "Unlock",
    Description: "Opens the lock for 10 seconds",
    Payload: {
      content: JSON.stringify({ action: "unlock", seconds: 10 }),
      contentType: "application/json",
    },
  },
});
```

Set the instruction with `Payload`, or with `PayloadTemplate` and `MandatoryParameters`. **`content` and the `BIN` values of parameters must be text**, which deploy sends as UTF-8. Don't encode them as base64. `RoleArn` is only for the namespace `"AWS-IoT-FleetWise"`.

Only `DisplayName`, `Description` and `Tags` can change. Deploy doesn't manage whether a command is deprecated.

AWS IoT deletes a command at once only if it has been deprecated for more than 12 hours. Otherwise it schedules the deletion, and deploy doesn't wait for it. Until then, you can't create a command with the same `CommandId`.

## Package version

This adds a version to a software package that already exists:

```ts [infra/iot.ts]
import { IoTPackageVersion } from "@notation/aws/resources/iot";

export const firmware210 = new IoTPackageVersion("iot:firmware:2.1.0", {
  config: {
    PackageName: "sensor-firmware",
    VersionName: "2.1.0",
    Description: "Saves power at night",
    Attributes: { board: "esp32" },
    Artifact: {
      s3Location: { bucket: "sensor-firmware", key: "2.1.0.bin" },
    },
  },
});
```

**A new version is a draft, and deploy never publishes it.** Publish it in the AWS console before you use it in a job. AWS IoT only accepts changes of `Attributes` while the version is a draft. Each update sends all settings, so a change of the description of a published version can fail too.

Deploy refuses to remove `Description`, `Attributes`, `Artifact` or `Recipe` after you set it. Notation doesn't manage the software bill of materials. If the version is the default of its package, remove that setting before you delete it. A delete leaves the file in S3.

## Stream

A stream gives devices access to files in S3 over their MQTT connection:

```ts [infra/iot.ts]
import { IoTStream } from "@notation/aws/resources/iot";

export const firmware = new IoTStream("iot:firmware", {
  config: {
    StreamId: `${app}--${stage}--firmware`,
    Description: "Firmware of the sensors",
    RoleArn: "arn:aws:iam::123456789012:role/read-firmware",
    Files: [
      { fileId: 1, s3Location: { bucket: "sensor-firmware", key: "2.1.0.bin" } },
    ],
  },
});
```

`RoleArn` is a role that AWS IoT can assume to read the files. A stream can have 10 files of up to 24 MB. A delete removes the stream and leaves the files in S3.

## Fleet metric

A fleet metric runs a search over your devices at an interval and sends the result to CloudWatch. Turn on fleet indexing in the AWS IoT settings first:

```ts [infra/iot.ts]
import { IoTFleetMetric } from "@notation/aws/resources/iot";

export const online = new IoTFleetMetric("iot:online", {
  config: {
    MetricName: `${app}--${stage}--online`,
    Description: "Sensors that are connected",
    IndexName: "AWS_Things",
    QueryString: "connectivity.connected:true",
    QueryVersion: "2017-09-30",
    AggregationField: "registry.version",
    AggregationType: { name: "Statistics", values: ["count"] },
    Period: 300,
    Unit: "Count",
  },
});
```

`Period` is from 60 to 86,400 seconds. After a delete, AWS IoT sends no new values.

## Scheduled audit

An audit by AWS IoT Device Defender checks the settings of your account and devices. Turn on the checks in the audit settings of the account first, then set when they run:

```ts [infra/iot.ts]
import { IoTScheduledAudit } from "@notation/aws/resources/iot";

export const weekly = new IoTScheduledAudit("iot:weekly-audit", {
  config: {
    ScheduledAuditName: `${app}--${stage}--weekly`,
    Frequency: "WEEKLY",
    DayOfWeek: "MON",
    TargetCheckNames: ["DEVICE_CERTIFICATE_EXPIRING_CHECK"],
  },
});
```

`DayOfWeek` is for `"WEEKLY"` and `"BIWEEKLY"`. `DayOfMonth` is for `"MONTHLY"`, from `"1"` to `"31"` or `"LAST"`. Set only the one that fits `Frequency`. If you change `Frequency` and each later deploy still plans to remove the old day, AWS has kept it. It has no effect on the schedule.

## Audit suppression

A suppression hides a finding that you accept, for a check and a resource:

```ts [infra/iot.ts]
import { IoTAuditSuppression } from "@notation/aws/resources/iot";

export const adminPolicy = new IoTAuditSuppression("iot:admin-policy", {
  config: {
    CheckName: "IOT_POLICY_OVERLY_PERMISSIVE_CHECK",
    ResourceIdentifier: {
      policyVersionIdentifier: { policyName: "admin", policyVersionId: "1" },
    },
    SuppressIndefinitely: false,
    ExpirationDate: new Date("2027-06-30T00:00:00Z"),
    Description: "Only used in the test lab",
  },
});
```

Set `SuppressIndefinitely` to `true` and leave out `ExpirationDate` for a suppression without an end. **Check the suppression in AWS after you change it from one to the other**, because AWS doesn't document whether it clears the old date.

`CheckName` and `ResourceIdentifier` can't change. After a delete, audits report the finding again.

## Mitigation action

A mitigation action is a change that you can apply to the findings of an audit. Each action has a single entry in `ActionParams`:

```ts [infra/iot.ts]
import { IoTMitigationAction } from "@notation/aws/resources/iot";

export const quarantine = new IoTMitigationAction("iot:quarantine", {
  config: {
    ActionName: `${app}--${stage}--quarantine`,
    RoleArn: "arn:aws:iam::123456789012:role/iot-mitigation",
    ActionParams: {
      addThingsToThingGroupParams: { thingGroupNames: ["quarantine"] },
    },
  },
});
```

The other entries are `updateDeviceCertificateParams`, `updateCACertificateParams`, `replaceDefaultPolicyVersionParams`, `enableIoTLoggingParams` and `publishFindingToSnsParams`. Deploy only defines the action, and doesn't apply it to a device.

## Custom metric and dimension

Device Defender Detect watches how devices behave. **AWS closed Detect to new customers on August 31, 2026**, so these resources only work in accounts that already used it.

A custom metric is a value that your devices report. A dimension limits a metric to some MQTT topics:

```ts [infra/iot.ts]
import { IoTCustomMetric, IoTDimension } from "@notation/aws/resources/iot";

export const battery = new IoTCustomMetric("iot:battery", {
  config: {
    MetricName: `${app}--${stage}--battery`,
    DisplayName: "Battery level",
    MetricType: "number",
  },
});

export const alarms = new IoTDimension("iot:alarms", {
  config: {
    DimensionName: `${app}--${stage}--alarms`,
    Type: "TOPIC_FILTER",
    StringValues: ["sensors/+/alarms"],
  },
});
```

`MetricType` is `"number"`, `"number-list"`, `"string-list"` or `"ip-address-list"`, and can't change. Remove a custom metric from every security profile before you delete it.

## Security profile

A security profile says which behaviour of a device is normal. Device Defender Detect reports a device that breaks a rule:

```ts [infra/iot.ts]
import { IoTSecurityProfile } from "@notation/aws/resources/iot";

export const sensorBehaviour = new IoTSecurityProfile("iot:sensor-behaviour", {
  config: {
    SecurityProfileName: `${app}--${stage}--sensor-behaviour`,
    Behaviors: [
      {
        name: "few-messages",
        metric: "aws:num-messages-sent",
        criteria: {
          comparisonOperator: "less-than",
          value: { count: 100 },
          durationSeconds: 300,
          consecutiveDatapointsToAlarm: 1,
          consecutiveDatapointsToClear: 1,
        },
      },
    ],
  },
});
```

It only watches devices after you [attach](#security-profile-attachment) it. Detect is closed to new customers, as [above](#custom-metric-and-dimension).

`AlertTargets` sends alerts to an SNS topic, and `MetricsExportConfig` sends metrics to an MQTT topic. Use `AdditionalMetricsToRetainV2` in place of `AdditionalMetricsToRetain`, which AWS has deprecated.

Deploy refuses to remove a setting after you set it. If someone else changes the profile at the same time as deploy, the last change wins.

## Security profile attachment

This applies a [security profile](#security-profile) to the devices of a thing group:

```ts [infra/iot.ts]
import { IoTSecurityProfileAttachment } from "@notation/aws/resources/iot";

export const watchSensors = new IoTSecurityProfileAttachment("iot:watch-sensors", {
  config: {
    SecurityProfileName: sensorBehaviour.outputRef("SecurityProfileName"),
    SecurityProfileTargetArn:
      "arn:aws:iot:eu-west-1:123456789012:thinggroup/sensors",
  },
});
```

The target must be a thing group, so you can't attach a profile to all devices of the account. A thing group can have five profiles.

An attachment can't change. Deploy refuses one that already exists. If someone else attaches the profile between that check and the create, deploy takes the attachment over, and destroy later removes it.

## Permissions

Deploy needs the permissions of `iot` to create, describe, update and delete each resource that you declare, such as `iot:CreateRoleAlias`, `iot:DescribeRoleAlias`, `iot:UpdateRoleAlias` and `iot:DeleteRoleAlias`. These are the exceptions and additions:

| Resource | Permissions |
| :--- | :--- |
| Policy version | `iot:CreatePolicyVersion`, `iot:GetPolicyVersion` and `iot:DeletePolicyVersion` |
| Provisioning template version, job template | No update permission |
| Provisioning template | `iot:CreateProvisioningTemplate`, `iot:DescribeProvisioningTemplate`, `iot:UpdateProvisioningTemplate` and `iot:DeleteProvisioningTemplate` |
| Command, package version | `iot:GetCommand` and `iot:GetPackageVersion` in place of a describe permission |
| Policy attachment | `iot:AttachPolicy`, `iot:ListAttachedPolicies` and `iot:DetachPolicy` |
| Thing group membership | `iot:AddThingToThingGroup`, `iot:ListThingGroupsForThing` and `iot:RemoveThingFromThingGroup` |
| Security profile attachment | `iot:AttachSecurityProfile`, `iot:ListTargetsForSecurityProfile` and `iot:DetachSecurityProfile` |
| Every resource with `Tags` | `iot:ListTagsForResource`, `iot:TagResource` and `iot:UntagResource` |
| Role alias, stream, mitigation action, provisioning template, command with `RoleArn`, security profile with a role, job template with `PresignedUrlConfig` | `iam:PassRole` for the role |
