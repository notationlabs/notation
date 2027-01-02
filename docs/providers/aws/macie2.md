# Amazon Macie

Amazon Macie finds sensitive data in S3. Turn it on for a region, and then create jobs that look through your buckets. An administrator account can manage Macie for other accounts, which are its members. Custom data identifiers, allow lists and findings filters decide what Macie reports.

> **These resources are Untested.** They only follow AWS's documentation. Try them on a stage without production data or traffic first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) one of them, even with `--override-loss-protection`. You can still change them in place or destroy them.

| Class                                                   | Manages                                          | Status       |
| :------------------------------------------------------ | :----------------------------------------------- | :----------- |
| [`Macie2Account`](#turn-on-macie)                       | Macie in a region                                | **Untested** |
| [`Macie2ClassificationJob`](#job)                       | A search for sensitive data in S3                | **Untested** |
| [`Macie2CustomDataIdentifier`](#custom-data-identifier) | A pattern that counts as sensitive data          | **Untested** |
| [`Macie2Member`](#member)                               | An account that your Macie administrator manages | **Untested** |
| [`Macie2AllowList`](#allow-list)                        | Text that Macie ignores                          | **Untested** |
| [`Macie2FindingsFilter`](#findings-filter)              | Criteria that hide or select findings            | **Untested** |

Macie is an [optional service](./overview.md#optional-services), so install its package first:

```sh [Terminal]
@pm.add("@notation/blueprints-aws-macie2")
```

Import the classes from the path of the service, `@notation/aws/resources/macie2`.

## Turn on Macie

`Macie2Account` turns on Macie for your account in the region of the stage. AWS charges for it:

```ts [infra/security.ts]
import { Macie2Account } from "@notation/aws/resources/macie2";

export const macie = new Macie2Account("macie", {
  config: { FindingPublishingFrequency: "ONE_HOUR" },
});
```

| Parameter                    | Description                                                                                                                    |
| :--------------------------- | :----------------------------------------------------------------------------------------------------------------------------- |
| `FindingPublishingFrequency` | How often Macie publishes updates to policy findings: `"FIFTEEN_MINUTES"`, which is the default, `"ONE_HOUR"` or `"SIX_HOURS"` |
| `Status`                     | `"ENABLED"` or `"PAUSED"`. Without it, deploy leaves the status as it is                                                       |
| `CancelJobs`                 | Must be `true` for `Status: "PAUSED"`                                                                                          |

An account has one Macie in each region, so declare it in one stage of one app. Deploy fails if Macie is already on.

**When you remove the resource, Macie deletes all its findings, jobs and settings in the region.** This includes those that your code doesn't have. Remove the member accounts first. A member has to leave its administrator first.

**`Status: "PAUSED"` cancels all jobs for good**, so deploy refuses it without `CancelJobs: true`. Macie keeps its settings and findings. While your code has both, deploy also pauses Macie again if someone resumes it, and cancels the jobs that were started meanwhile.

The other Macie resources work only while Macie is on. Call `dependOn`, so that deploy creates them later and destroys them earlier. This is for the [identifier below](#custom-data-identifier):

```ts [infra/security.ts]
orders.dependOn(macie);
```

If a read fails with status 403, deploy takes Macie for off, unless the message says that you aren't authorized. AWS gives the same status for both.

## Custom data identifier

Macie knows common kinds of sensitive data, such as credit card numbers. This adds the order numbers of a shop:

```ts [infra/security.ts]
import { Macie2CustomDataIdentifier } from "@notation/aws/resources/macie2";

export const orders = new Macie2CustomDataIdentifier("macie:orders", {
  config: {
    CustomDataIdentifierName: "shop-order",
    Regex: "ORD-[0-9]{8}",
    Keywords: ["order"],
    MaximumMatchDistance: 30,
    SeverityLevels: [{ occurrencesThreshold: 1, severity: "LOW" }],
  },
});
```

With `Keywords`, one of them must come before the match, at most `MaximumMatchDistance` characters away. `IgnoreWords` lists text that doesn't count. The state shows all of these as plain text, so don't use real customer data.

Only `Tags` can change. To change the pattern, declare another identifier with a new ID.

**When you remove an identifier, existing jobs still use it.** Replace those jobs too if they must stop.

## Job

This job looks through a bucket every Monday:

```ts [infra/security.ts]
import { Macie2ClassificationJob } from "@notation/aws/resources/macie2";

export const weekly = new Macie2ClassificationJob("macie:weekly", {
  config: {
    ClassificationJobName: "shop-weekly",
    JobType: "SCHEDULED",
    ScheduleFrequency: { weeklySchedule: { dayOfWeek: "MONDAY" } },
    S3JobDefinition: {
      bucketDefinitions: [
        { accountId: "123456789012", buckets: ["shop-uploads"] },
      ],
    },
    CustomDataIdentifierIds: [orders.outputRef("CustomDataIdentifierId")],
  },
});
```

**AWS charges for the data that a job analyzes.** Limit it with `SamplingPercentage`, or with `scoping` in `S3JobDefinition`.

| Parameter                                                   | Description                                                                                                                                    |
| :---------------------------------------------------------- | :--------------------------------------------------------------------------------------------------------------------------------------------- |
| `ClassificationJobName`                                     | Required                                                                                                                                       |
| `JobType`                                                   | Required. `"ONE_TIME"` runs at once, when you deploy. `"SCHEDULED"` needs `ScheduleFrequency`                                                  |
| `S3JobDefinition`                                           | Required. `bucketDefinitions` names the buckets, and `bucketCriteria` selects them on each run. Use one of them. `scoping` selects the objects |
| `ScheduleFrequency`                                         | `dailySchedule: {}`, `weeklySchedule` or `monthlySchedule`. Macie skips a month that doesn't have the day                                      |
| `InitialRun`                                                | For a scheduled job, `true` analyzes the objects that exist at once. `false` analyzes only objects that change after you create the job        |
| `SamplingPercentage`                                        | The percentage of the objects to analyze                                                                                                       |
| `ManagedDataIdentifierSelector`, `ManagedDataIdentifierIds` | Which identifiers of AWS the job uses. Set the IDs only with `"INCLUDE"` or `"EXCLUDE"`                                                        |
| `AllowListIds`, `CustomDataIdentifierIds`                   | Up to 10 allow lists and 30 custom data identifiers                                                                                            |
| `Description`                                               |                                                                                                                                                |
| `JobStatus`                                                 | `"USER_PAUSED"` pauses the job, and `"RUNNING"` resumes it. Without it, deploy leaves this as it is                                            |
| `Tags`                                                      |                                                                                                                                                |

**Only `JobStatus` and `Tags` can change.** Deploy refuses any other change, because it would pay for another analysis. Declare another job with a new ID and a new name instead, and remove the old one.

- You can't create a paused job. Macie cancels a one-time job that stays paused for 30 days.
- Deploy never starts a job again that is complete or cancelled. The output `CurrentStatus` shows this. If someone cancels a job, deploy fails only if your code has `JobStatus`, so set it to `"RUNNING"` if you depend on the job.
- Deploy refuses a name that another job has, unless that one is cancelled. So a deploy that was interrupted can't start a second job. Cancel the first one in Macie and deploy again.

Macie can't delete a job. When you remove the resource, deploy cancels it, and Macie keeps its record.

## Member

Deploy this with the administrator account:

```ts [infra/security.ts]
import { Macie2Member } from "@notation/aws/resources/macie2";

export const payments = new Macie2Member("macie:payments", {
  config: {
    AccountId: "123456789012",
    Email: "payments@example.com",
  },
});
```

- For an account in your AWS organization, **this turns on Macie in that account**, which AWS charges for.
- Any other account needs an invitation. Deploy doesn't send it, so invite the account in Macie. The account must then accept.

Only `Tags` can change. Deploy refuses a change of `AccountId` or `Email`, and refuses a member that already exists. It can't see whether the email address differs from your code, and it doesn't suspend or resume Macie.

**Macie refuses to delete an active member.** Disassociate the account in Macie before you destroy the resource. Macie then stays on in that account.

## Allow list

An allow list names text that isn't sensitive, such as the phone number of your shop:

```ts [infra/security.ts]
import { Macie2AllowList } from "@notation/aws/resources/macie2";

export const known = new Macie2AllowList("macie:known", {
  config: {
    AllowListName: "shop-known",
    Criteria: { regex: "\\+15555550123" },
  },
});
```

Set either `regex`, or `s3WordsList` with the `bucketName` and `objectKey` of a text file. **Macie refuses a change from one to the other**, so declare a new list for that. A change of anything else works, but deploy refuses to remove `Description`.

Deploy doesn't check whether Macie can read the file. Look at the status of the list in Macie. A destroy fails while an unfinished job uses the list, because deploy doesn't force the deletion.

## Findings filter

This archives all findings of one bucket:

```ts [infra/security.ts]
import { Macie2FindingsFilter } from "@notation/aws/resources/macie2";

export const samples = new Macie2FindingsFilter("macie:samples", {
  config: {
    FindingsFilterName: "shop-samples",
    Action: "ARCHIVE",
    FindingCriteria: {
      criterion: {
        "resourcesAffected.s3Bucket.name": { eq: ["shop-samples"] },
      },
    },
  },
});
```

**`"ARCHIVE"` hides matching findings.** `"NOOP"` only saves the criteria. `Position` sets the order of the filters. All parameters can change, but deploy refuses to remove `Description` or `Position`.

If a deploy stops while it creates an identifier, a list or a filter, look for it in Macie before you deploy again, and delete it if it is yours.

## Permissions

Deploy needs these permissions of `macie2`, and `TagResource` and `UntagResource` for the tags:

| Resource               | Permissions                                                                                                              |
| :--------------------- | :----------------------------------------------------------------------------------------------------------------------- |
| Account                | `EnableMacie`, `GetMacieSession`, `UpdateMacieSession`, `DisableMacie`, and `iam:CreateServiceLinkedRole` the first time |
| Job                    | `CreateClassificationJob`, `ListClassificationJobs`, `DescribeClassificationJob`, `UpdateClassificationJob`              |
| Custom data identifier | `CreateCustomDataIdentifier`, `GetCustomDataIdentifier`, `DeleteCustomDataIdentifier`                                    |
| Member                 | `CreateMember`, `GetMember`, `DeleteMember`                                                                              |
| Allow list             | `CreateAllowList`, `GetAllowList`, `UpdateAllowList`, `DeleteAllowList`                                                  |
| Findings filter        | `CreateFindingsFilter`, `GetFindingsFilter`, `UpdateFindingsFilter`, `DeleteFindingsFilter`                              |
