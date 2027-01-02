# Amazon QuickSight

Amazon QuickSight, which AWS now also calls Quick Sight and Quick, shows data in dashboards and answers questions about it. These resources manage who can do what in QuickSight, when its data refreshes, and how it connects to your network.

> **These resources are Untested.** They only follow AWS's documentation. Try them on a stage without production users first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) one of them, even with `--override-loss-protection`. You can still destroy them.

| Class | Manages | Status |
| :--- | :--- | :--- |
| [`QuickSightNamespace`](#namespace) | A separate set of users and groups | **Untested** |
| [`QuickSightGroup`](#group-and-membership) | A group of users | **Untested** |
| [`QuickSightGroupMembership`](#group-and-membership) | A user in a group | **Untested** |
| [`QuickSightCustomPermissions`](#custom-permissions) | Features that are turned off for some users | **Untested** |
| [`QuickSightAccountCustomization`](#account-customization) | The default theme and email template of a namespace | **Untested** |
| [`QuickSightApprovalPolicy`](#approval-policy) | Who must approve that something is shared or published | **Untested** |
| [`QuickSightDlpSetting`](#dlp-setting) | What happens to content with a sensitivity label | **Untested** |
| [`QuickSightLimitsProfile`](#limits-profile) | How much of a resource users can use | **Untested** |
| [`QuickSightSpace`](#space) | A place where people collect files and resources | **Untested** |
| [`QuickSightRefreshSchedule`](#refresh-schedules) | When a dataset refreshes | **Untested** |
| [`QuickSightKnowledgeBaseRefreshSchedule`](#refresh-schedules) | When a knowledge base refreshes | **Untested** |
| [`QuickSightTemplateAlias`](#template-and-theme-aliases) | A name for a version of a template | **Untested** |
| [`QuickSightThemeAlias`](#template-and-theme-aliases) | A name for a version of a theme | **Untested** |
| [`QuickSightVPCConnection`](#vpc-connection) | Access from QuickSight to data in a VPC | **Untested** |

QuickSight is an [optional service](./overview.md#optional-services), so install its package first:

```sh [Terminal]
@pm.add("@notation/blueprints-aws-quicksight")
```

Notation doesn't manage the QuickSight subscription, users, datasets, knowledge bases, templates, themes or dashboards. Create them outside Notation and use their names, IDs or ARNs in your code.

## What the resources have in common

Import the classes from the path of the service, `@notation/aws/resources/quicksight`.

- **The account ID is a parameter.** Set `AwsAccountId` to the ID of the AWS account that you deploy to. A limits profile calls it `AccountId`, and an approval policy has none.
- **Names and IDs are fixed.** Deploy refuses a change of a name, an ID or a namespace, and fails if the resource already exists.
- **Descriptions and some other settings are required.** AWS doesn't document whether an update that leaves out a setting also clears it.
- **`Tags` is an object**, such as `{ team: "sales" }`. Deploy removes a tag that isn't in your code. Only namespaces, custom permissions, account customizations, DLP settings and VPC connections have tags here.

## Namespace

Users in one namespace can't see the users and groups of another, so you can use a namespace for each of your customers. Namespaces need the Enterprise edition:

```ts [infra/quicksight.ts]
import { QuickSightNamespace } from "@notation/aws/resources/quicksight";

const AwsAccountId = "123456789012";

export const acme = new QuickSightNamespace("quicksight:acme", {
  config: {
    AwsAccountId,
    Namespace: "acme",
    IdentityStore: "QUICKSIGHT",
  },
});
```

**Destroying a namespace deletes its users and groups.** Dashboards, analyses, datasets and data sources stay.

Deploy waits until QuickSight has created or deleted the namespace. If the creation fails, delete the namespace and deploy again. Only `Tags` can change.

## Group and membership

You can share a dashboard with a group instead of with each user. This group has one member, who must already be a user in the same namespace:

```ts [infra/quicksight.ts]
import {
  QuickSightGroup,
  QuickSightGroupMembership,
} from "@notation/aws/resources/quicksight";

export const analysts = new QuickSightGroup("quicksight:analysts", {
  config: {
    AwsAccountId,
    Namespace: acme.outputRef("Namespace"),
    GroupName: "analysts",
    Description: "People who build dashboards",
  },
});

export const maria = new QuickSightGroupMembership("quicksight:maria", {
  config: {
    AwsAccountId,
    Namespace: acme.outputRef("Namespace"),
    GroupName: analysts.outputRef("GroupName"),
    MemberName: "maria",
  },
});
```

Use `"default"` as the `Namespace` if you don't use namespaces. An [approval policy](#approval-policy) takes the group's output `Arn`.

Destroying a group takes away what its members could access through it, also if you added the members outside Notation. Destroying a membership keeps the user.

## Custom permissions

A custom permissions profile turns features off. You then assign the profile to users or roles in QuickSight:

```ts [infra/quicksight.ts]
import { QuickSightCustomPermissions } from "@notation/aws/resources/quicksight";

export const noExports = new QuickSightCustomPermissions(
  "quicksight:no-exports",
  {
    config: {
      AwsAccountId,
      CustomPermissionsName: "no-exports",
      Capabilities: { ExportToCsv: "DENY", ExportToExcel: "DENY" },
      Governance: { DefaultCategoryEffects: {} },
    },
  },
);
```

`Governance.DefaultCategoryEffects` can turn off whole categories of features, with `"DENY_BY_DEFAULT"` for each. AWS doesn't document what it returns when the object is empty. If each deploy updates the profile without a change in your code, that is why.

## Account customization

An account customization sets the theme and the email template that a namespace uses by default:

```ts [infra/quicksight.ts]
import { QuickSightAccountCustomization } from "@notation/aws/resources/quicksight";

export const branding = new QuickSightAccountCustomization(
  "quicksight:branding",
  {
    config: {
      AwsAccountId,
      Namespace: acme.outputRef("Namespace"),
      AccountCustomization: {
        DefaultTheme:
          "arn:aws:quicksight:eu-west-1:123456789012:theme/acme-theme",
      },
    },
  },
);
```

Share the theme with the namespace first. `Namespace` is required, so this resource can't manage the customization of the whole account. A namespace's customization overrides that one. After a delete, the namespace loses this styling.

## Approval policy

With an approval policy, members of some groups need an approval before they share or publish something:

```ts [infra/quicksight.ts]
import { QuickSightApprovalPolicy } from "@notation/aws/resources/quicksight";

export const sharing = new QuickSightApprovalPolicy("quicksight:sharing", {
  config: {
    PolicyId: "sharing",
    Name: "Sharing",
    Description: "A lead approves what analysts share",
    Actions: ["SHARE"],
    AssetTypes: ["SPACE", "KNOWLEDGE_BASE"],
    ApplicableTo: {
      Type: "GROUP",
      GroupArns: [analysts.outputRef("Arn").map((arn) => arn!)],
    },
    ApprovalGroups: [
      "arn:aws:quicksight:eu-west-1:123456789012:group/acme/leads",
    ],
  },
});
```

The type of `Arn` allows `undefined`, which the `.map()` removes.

`Actions` can have `"SHARE"` and `"PUBLISH"`. `AssetTypes` can have `"AGENT"`, `"SPACE"`, `"KNOWLEDGE_BASE"` and `"FLOW"`. By default, a policy can apply to 5 groups and have 5 groups of approvers. After a delete, people can share and publish without this approval.

## DLP setting

A data loss prevention (DLP) setting reads the sensitivity labels of Microsoft Purview, and allows, warns about or blocks content with a label:

```ts [infra/quicksight.ts]
import { QuickSightDlpSetting } from "@notation/aws/resources/quicksight";

export const purview = new QuickSightDlpSetting("quicksight:purview", {
  config: {
    AwsAccountId,
    DlpSettingId: "purview",
    Name: "Purview labels",
    ProviderType: "MICROSOFT_PURVIEW",
    ProviderConfig: {
      MicrosoftPurview: {
        Credentials: {
          SecretArn:
            "arn:aws:secretsmanager:eu-west-1:123456789012:secret:purview-AbCdEf",
        },
        LabelActionMappings: [
          {
            LabelId: "3f2b8c1e-confidential",
            LabelName: "Confidential",
            Action: "BLOCK",
          },
        ],
        UnmappedAction: "WARN",
      },
    },
    ProviderOutageAction: "BLOCK",
    Enabled: true,
  },
});
```

The credentials stay in Secrets Manager, and your code only has the ARN of the secret. `ProviderOutageAction` applies when QuickSight can't reach Purview.

**Deploy can't see a change of `Enabled` that someone makes outside Notation.** After a delete, QuickSight no longer enforces the labels.

## Limits profile

A limits profile sets the most that a user can use of a resource:

```ts [infra/quicksight.ts]
import { QuickSightLimitsProfile } from "@notation/aws/resources/quicksight";

export const limits = new QuickSightLimitsProfile("quicksight:limits", {
  config: {
    AccountId: AwsAccountId,
    ProfileName: "analysts",
    Description: "Limits for analysts",
    ResourceLimits: {
      INDEX_STORAGE: { maxValue: 10, unit: "GB" },
      AGENT_HOURS: { maxValue: 20, unit: "HOURS" },
    },
  },
});
```

`unit` is `"MB"`, `"GB"`, `"HOURS"` or `"DAYS"`. QuickSight makes the ID of the profile, so two profiles can have the same name. Notation doesn't assign the profile to users.

## Space

People add files, dashboards, topics and other resources to a space. Notation manages only its name and description:

```ts [infra/quicksight.ts]
import { QuickSightSpace } from "@notation/aws/resources/quicksight";

export const sales = new QuickSightSpace("quicksight:sales", {
  config: {
    AwsAccountId,
    SpaceId: "sales",
    Name: "Sales",
    Description: "Reports of the sales team",
  },
});
```

**Destroying a space also removes what people added to it**, such as uploaded files. Deploy doesn't check whether the space is empty. Share the space and add resources in QuickSight, because this resource doesn't manage its permissions or contents.

## Refresh schedules

A dataset or a knowledge base holds a copy of data, and a schedule says when QuickSight loads it again:

```ts [infra/quicksight.ts]
import {
  QuickSightKnowledgeBaseRefreshSchedule,
  QuickSightRefreshSchedule,
} from "@notation/aws/resources/quicksight";

export const ordersDaily = new QuickSightRefreshSchedule(
  "quicksight:orders-daily",
  {
    config: {
      AwsAccountId,
      DataSetId: "orders",
      ScheduleId: "daily",
      RefreshType: "FULL_REFRESH",
      ScheduleFrequency: {
        Interval: "DAILY",
        Timezone: "Europe/London",
        TimeOfTheDay: "06:00",
      },
      StartAfterDateTime: new Date("2027-02-01T00:00:00Z"),
    },
  },
);

export const handbookWeekly = new QuickSightKnowledgeBaseRefreshSchedule(
  "quicksight:handbook-weekly",
  {
    config: {
      AwsAccountId,
      KnowledgeBaseId: "handbook",
      ScheduleId: "weekly",
      ScheduleFrequency: {
        Interval: "WEEKLY",
        RefreshOnDay: { DayOfWeek: "MONDAY" },
      },
      StartTime: new Date("2027-02-01T06:00:00Z"),
      State: "ENABLED",
    },
  },
);
```

A dataset can have 5 schedules, and a knowledge base can have 1. To pause the schedule of a knowledge base, set `State` to `"DISABLED"`. After a delete, the data stays, but QuickSight no longer refreshes it on this schedule.

## Template and theme aliases

Templates and themes have numbered versions. An alias is a name for one of them, so a dashboard can use `live` while you work on the next version:

```ts [infra/quicksight.ts]
import {
  QuickSightTemplateAlias,
  QuickSightThemeAlias,
} from "@notation/aws/resources/quicksight";

export const liveReport = new QuickSightTemplateAlias(
  "quicksight:live-report",
  {
    config: {
      AwsAccountId,
      TemplateId: "sales-report",
      AliasName: "live",
      TemplateVersionNumber: 3,
    },
  },
);

export const liveTheme = new QuickSightThemeAlias("quicksight:live-theme", {
  config: {
    AwsAccountId,
    ThemeId: "acme-theme",
    AliasName: "live",
    ThemeVersionNumber: 2,
  },
});
```

Change the version number to move the alias. After a delete, the version stays, but nothing can find it by the alias.

## VPC connection

With a VPC connection, QuickSight can read from a database that isn't on the internet. It creates a network interface in each of the subnets:

```ts [infra/quicksight.ts]
import { QuickSightVPCConnection } from "@notation/aws/resources/quicksight";

export const warehouse = new QuickSightVPCConnection("quicksight:warehouse", {
  config: {
    AwsAccountId,
    VPCConnectionId: "warehouse",
    Name: "Warehouse",
    SubnetIds: ["subnet-0a1b2c3d", "subnet-4e5f6a7b"],
    SecurityGroupIds: ["sg-0a1b2c3d"],
    DnsResolvers: [],
    RoleArn: "arn:aws:iam::123456789012:role/quicksight-vpc",
  },
});
```

The subnets must be in at least two Availability Zones, and the role must let QuickSight manage network interfaces. `DnsResolvers` is a list of IP addresses, which can be empty.

Deploy waits until QuickSight has created, updated or deleted the connection. **It can't see a change of the subnets that someone makes outside Notation.** After a delete, data sources that use the connection can't reach your VPC.

## Permissions

Deploy needs the permissions of `quicksight` to create, describe, update and delete each resource that you declare, such as `quicksight:CreateGroup`, `quicksight:DescribeGroup`, `quicksight:UpdateGroup` and `quicksight:DeleteGroup`. These are the exceptions and additions:

| Resource | Permissions |
| :--- | :--- |
| Namespace, group membership | No update permission |
| Every resource with `Tags` | `quicksight:ListTagsForResource`, `quicksight:TagResource` and `quicksight:UntagResource` |
| Space | `quicksight:TagResource` for some requests |
| Knowledge base refresh schedule | `quicksight:PassDataSource` for some requests |
| VPC connection | `iam:PassRole` for the role |
