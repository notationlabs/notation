# Data Loss Prevention

Cloudflare Data Loss Prevention (DLP) looks for sensitive data, such as card numbers, in web traffic and email. A DLP profile is a set of detection entries, which say what to look for. The resources on this page add to your profiles and classify what they find.

> **These resources are Untested.** Notation's tests don't run them against Cloudflare, so the resources only follow Cloudflare's documentation. Try them on a stage without production traffic first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) one of them, even with `--override-loss-protection`. You can still change them in place or destroy them.

| Class | Manages | Status |
| :--- | :--- | :--- |
| [`DLPCustomPromptTopic`](#prompt-topic) | A topic to detect in prompts to generative AI | **Untested** |
| [`DLPDataTag`](#data-tag) | A label in a data tag category | **Untested** |
| [`DLPSensitivityLevel`](#sensitivity-level) | A level in a sensitivity group | **Untested** |
| [`DLPDataClass`](#data-class) | A rule that combines detection entries, tags and levels | **Untested** |
| [`DLPEmailRule`](#email-rule) | Which outbound email is blocked | **Untested** |
| [`DLPProximityWordValidator`](#proximity-word-validator) | Words near a match that change its confidence | **Untested** |
| [`DLPWorkerValidator`](#worker-validator) | A Worker that checks matches | **Untested** |

Notation doesn't manage profiles, detection entries, data tag categories or sensitivity groups. Create them in the Cloudflare dashboard, or with Cloudflare's API, and copy their IDs into your code.

Deploying these resources requires `CLOUDFLARE_ACCOUNT_ID` and a `CLOUDFLARE_API_TOKEN` with the **Zero Trust Write** permission on the account (see [Cloudflare Overview](./overview.md)).

Deploy changes every parameter in place, except for the IDs of the parents, which are `CategoryId`, `SensitivityGroupId` and `ProfileId`. Deploy refuses a new value for those, and doesn't notice if they change outside Notation.

**`Description` is required**, because Cloudflare doesn't document how to remove a description. It can be `""`.

## Prompt topic

A prompt topic detects prompts about a subject that people send to generative AI:

```ts [infra/dlp.ts]
import { dlp } from "@notation/cloudflare/resources";

export const salaries = new dlp.DLPCustomPromptTopic("topic:salaries", {
  config: {
    TopicName: "Salaries",
    Topic: "employee salaries",
    Description: "Prompts about what employees earn",
    Enabled: true,
    ProfileId: "<DLP profile ID>",
  },
});
```

`Topic` has 2 to 50 characters. `ProfileId` adds the topic to a custom profile and is optional.

## Data tag

A data tag is a label for content, and belongs to a data tag category:

```ts [infra/dlp.ts]
export const payroll = new dlp.DLPDataTag("tag:payroll", {
  config: {
    CategoryId: "<data tag category ID>",
    DataTagName: "Payroll",
    Description: "Salaries and payslips",
  },
});
```

## Sensitivity level

A sensitivity level says how confidential content is, and belongs to a sensitivity group:

```ts [infra/dlp.ts]
export const restricted = new dlp.DLPSensitivityLevel("level:restricted", {
  config: {
    SensitivityGroupId: "<sensitivity group ID>",
    SensitivityLevelName: "Restricted",
    Description: "Only for the finance team",
  },
});
```

Notation doesn't manage the order of the levels in a group.

## Data class

A data class is a reusable rule. Its expression combines detection entries and other data classes, and the class gives the content that matches its tags and levels:

```ts [infra/dlp.ts]
export const payslips = new dlp.DLPDataClass("class:payslips", {
  config: {
    DataClassName: "Payslips",
    Description: "Documents that show a salary",
    Expression: "<expression>",
    DataTags: [payroll.outputRef("DataTagId")],
    SensitivityLevels: [
      {
        group_id: "<sensitivity group ID>",
        level_id: restricted.outputRef("SensitivityLevelId"),
      },
    ],
  },
});
```

Cloudflare's API reference doesn't describe the syntax of `Expression`. Build the class in the dashboard once, and copy the expression that the API returns for it.

## Email rule

An email rule blocks outbound email that matches all of its conditions. It needs Microsoft 365 with an E3 or E5 license, and Cloudflare's DLP Assist add-in for Outlook. This rule blocks email that matches a DLP profile:

```ts [infra/dlp.ts]
export const noCards = new dlp.DLPEmailRule("email:no-cards", {
  config: {
    EmailRuleName: "No card numbers",
    Description: "Stops card numbers from leaving by email",
    Enabled: true,
    Action: { action: "Block", message: "Remove the card number first." },
    Conditions: [
      {
        selector: "DLPProfiles",
        operator: "InList",
        value: ["<DLP profile ID>"],
      },
    ],
  },
});
```

The selectors `Recipients` and `Sender` match email addresses. Cloudflare checks the form of `value` when you deploy.

Notation doesn't manage the priority of the rules. Set it in the dashboard. **A deleted rule no longer blocks email**, and deploy deletes it without asking for approval.

## Proximity word validator

A proximity word validator changes how confident Cloudflare is in a match, based on the words near it:

```ts [infra/dlp.ts]
export const cardWords = new dlp.DLPProximityWordValidator("words:card", {
  config: {
    ValidatorName: "Card words",
    Words: [
      { word: "visa", weight: "strong" },
      { word: "expiry", weight: "moderate" },
    ],
  },
});
```

Matching ignores case, so the same word can't appear twice with different capitals.

**The validator does nothing until you attach it to a detection entry**, which you do outside Notation. Deploy keeps the attachments when it changes the validator. Cloudflare refuses to delete a validator while an entry uses it, so detach it first.

## Worker validator

A Worker validator sends matches to one of your Workers, which can change the confidence of a match or reject it. First deploy a Worker that exports `DlpValidationEntrypoint` with a `validate` method. Then register it:

```ts [infra/dlp.ts]
export const cardCheck = new dlp.DLPWorkerValidator("worker:card-check", {
  config: {
    ValidatorName: "Card check",
    ScriptTag: "<script tag>",
    Default: null, // ← the verdict if the Worker can't answer
  },
});
```

- **`ScriptTag`** is the ID that Cloudflare gives the Worker, and not its name. Notation's Worker resources don't output it, so copy it from Cloudflare's API.
- **`Default`** is required, because Cloudflare doesn't document how to remove it. Cloudflare doesn't document its values either, so Notation accepts any JSON value and sends it as it is.

As with the other validator, you attach it to a detection entry outside Notation, and detach it before you delete it.

## Delete a resource

Data classes can refer to a prompt topic, a data tag, a sensitivity level or another data class by its ID. A delete loses the ID, and a new resource gets another one. Cloudflare doesn't document what happens to the data classes that still have the old ID. Deploy and [`notation destroy`](../../cli/destroy.md) therefore ask you to approve these deletes.

## Resources that already exist

Deploy never searches for an existing resource to take over. If a deploy stops while it creates one, the next deploy creates it again and prints a warning. The account can then have two of them. Delete the one that Notation doesn't know about in the Cloudflare dashboard. See [Unfinished creates](../../core/recovery.md#unfinished-creates).

## Reference

Every class derives `AccountId` from `CLOUDFLARE_ACCOUNT_ID`. None of these resources can move to another account, so deploy refuses a change to it.

`dlp.DLPCustomPromptTopic` outputs `CustomPromptTopicId`:

| Parameter | Description |
| :--- | :--- |
| `TopicName` | Required name |
| `Topic` | Required topic of 2 to 50 characters |
| `Description` | Required description |
| `Enabled` | Required. Whether the topic is on |
| `ProfileId` | Immutable ID of a custom profile |

`dlp.DLPDataTag` outputs `DataTagId`:

| Parameter | Description |
| :--- | :--- |
| `CategoryId` | Required, immutable ID of the category |
| `DataTagName` | Required name |
| `Description` | Required description |

`dlp.DLPSensitivityLevel` outputs `SensitivityLevelId`:

| Parameter | Description |
| :--- | :--- |
| `SensitivityGroupId` | Required, immutable ID of the group |
| `SensitivityLevelName` | Required name |
| `Description` | Required description |

`dlp.DLPDataClass` outputs `DataClassId`:

| Parameter | Description |
| :--- | :--- |
| `DataClassName` | Required name |
| `Expression` | Required rule |
| `DataTags` | Required list of data tag IDs |
| `SensitivityLevels` | Required list of levels, each with a `group_id` and a `level_id` |
| `Description` | Required description |

`dlp.DLPEmailRule` outputs `EmailRuleId`:

| Parameter | Description |
| :--- | :--- |
| `EmailRuleName` | Required name |
| `Action` | Required. `{ action: "Block", message? }` |
| `Conditions` | Required list of `{ selector, operator, value }`. The selector is `"DLPProfiles"`, `"Recipients"` or `"Sender"`. The operator is `"InList"`, `"NotInList"`, `"MatchRegex"` or `"NotMatchRegex"` |
| `Enabled` | Required. Whether the rule is on |
| `Description` | Required description |

`dlp.DLPProximityWordValidator` outputs `ProximityWordValidatorId`:

| Parameter | Description |
| :--- | :--- |
| `ValidatorName` | Required name of at most 50 characters |
| `Words` | Required list of at most 100 `{ word, weight }`. The weight is `"strong"`, `"moderate"` or `"weak"` |

`dlp.DLPWorkerValidator` outputs `WorkerValidatorId`:

| Parameter | Description |
| :--- | :--- |
| `ValidatorName` | Required name of at most 50 characters |
| `ScriptTag` | Required script tag of the Worker |
| `Default` | Required fallback verdict, as any JSON value |

An account can have 100 validators of all kinds together. Cloudflare checks the limits on lengths and lists when you deploy.
