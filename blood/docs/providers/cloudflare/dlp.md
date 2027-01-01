# Data Loss Prevention

Cloudflare Data Loss Prevention (DLP) looks for sensitive data, such as card numbers, in web traffic and email. A DLP profile is a set of detection entries, which say what to look for. The resources on this page add to your profiles and classify what they find.

> **These resources are Untested.** Notation's tests don't run them against Cloudflare, so the resources only follow Cloudflare's documentation. Try them on a stage without production traffic first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) one of them, even with `--override-loss-protection`. You can still change them in place or destroy them.

| Function | Manages | Status |
| :--- | :--- | :--- |
| [`dlp_custom_prompt_topic`](#prompt-topic) | A topic to detect in prompts to generative AI | **Untested** |
| [`dlp_data_tag`](#data-tag) | A label in a data tag category | **Untested** |
| [`dlp_sensitivity_level`](#sensitivity-level) | A level in a sensitivity group | **Untested** |
| [`dlp_data_class`](#data-class) | A rule that combines detection entries, tags and levels | **Untested** |
| [`dlp_email_rule`](#email-rule) | Which outbound email is blocked | **Untested** |
| [`dlp_proximity_word_validator`](#proximity-word-validator) | Words near a match that change its confidence | **Untested** |

Notation doesn't manage profiles, detection entries, data tag categories or sensitivity groups. Create them in the Cloudflare dashboard, or with Cloudflare's API, and copy their IDs into your code.

Deploying these resources requires `CLOUDFLARE_ACCOUNT_ID` and a `CLOUDFLARE_API_TOKEN` with the **Zero Trust Write** permission on the account (see [Cloudflare Overview](./overview.md)).

Blood has no function for a validator that runs a Worker, because its fallback can be any JSON value. Use the [TypeScript resource](../../../../docs/providers/cloudflare/dlp.md#worker-validator) for it.

Deploy changes every option in place, except for the IDs of the parents, which are `category_id`, `sensitivity_group_id` and `profile_id`. Deploy refuses a new value for those, and doesn't notice if they change outside Notation.

**`description` is required**, because Cloudflare doesn't document how to remove a description. It can be `""`.

## Prompt topic

A prompt topic detects prompts about a subject that people send to generative AI:

```blood [infra/dlp.blood]
pub fn declare_dlp() needs { notation.cloudflare.Infra } {
    let _ = notation.cloudflare.dlp_custom_prompt_topic(
        id: "salaries",
        topic_name: "Salaries",
        topic: "employee salaries",
        description: "Prompts about what employees earn",
        enabled: true,
        profile_id: .Some(.Id("<DLP profile ID>")),
    )
}
```

`topic` has 2 to 50 characters. `profile_id` adds the topic to a custom profile and is optional. The other examples on this page go in the same function.

## Data tag

A data tag is a label for content, and belongs to a data tag category:

```blood [infra/dlp.blood]
let payroll = notation.cloudflare.dlp_data_tag(
    id: "payroll",
    category_id: .Id("<data tag category ID>"),
    data_tag_name: "Payroll",
    description: "Salaries and payslips",
)
```

## Sensitivity level

A sensitivity level says how confidential content is, and belongs to a sensitivity group:

```blood [infra/dlp.blood]
let restricted = notation.cloudflare.dlp_sensitivity_level(
    id: "restricted",
    sensitivity_group_id: .Id("<sensitivity group ID>"),
    sensitivity_level_name: "Restricted",
    description: "Only for the finance team",
)
```

Notation doesn't manage the order of the levels in a group.

## Data class

A data class is a reusable rule. Its expression combines detection entries and other data classes, and the class gives the content that matches its tags and levels:

```blood [infra/dlp.blood]
let _ = notation.cloudflare.dlp_data_class(
    id: "payslips",
    data_class_name: "Payslips",
    description: "Documents that show a salary",
    expression: "<expression>",
    data_tags: [.Output(payroll.data_tag_id())],
    sensitivity_levels: [.{
        group_id: .Id("<sensitivity group ID>"),
        level_id: .Output(restricted.sensitivity_level_id()),
    }],
)
```

Cloudflare's API reference doesn't describe the syntax of `expression`. Build the class in the dashboard once, and copy the expression that the API returns for it.

## Email rule

An email rule blocks outbound email that matches all of its conditions. It needs Microsoft 365 with an E3 or E5 license, and Cloudflare's DLP Assist add-in for Outlook. This rule blocks email that matches a DLP profile:

```blood [infra/dlp.blood]
let profiles: Vec<str> = ["<DLP profile ID>"]
let _ = notation.cloudflare.dlp_email_rule(
    id: "no-cards",
    email_rule_name: "No card numbers",
    description: "Stops card numbers from leaving by email",
    enabled: true,
    action: .{ action: .Block, message: .Some("Remove the card number first.") },
    conditions: [.{
        selector: .DLPProfiles,
        operator: .InList,
        value: notation.value(profiles),
    }],
)
```

The selectors `Recipients` and `Sender` match email addresses. Cloudflare checks the form of `value` when you deploy.

Notation doesn't manage the priority of the rules. Set it in the dashboard. **A deleted rule no longer blocks email**, and deploy deletes it without asking for approval.

## Proximity word validator

A proximity word validator changes how confident Cloudflare is in a match, based on the words near it:

```blood [infra/dlp.blood]
let _ = notation.cloudflare.dlp_proximity_word_validator(
    id: "card-words",
    validator_name: "Card words",
    words: [
        .{ word: "visa", weight: .Strong },
        .{ word: "expiry", weight: .Moderate },
    ],
)
```

Matching ignores case, so the same word can't appear twice with different capitals.

**The validator does nothing until you attach it to a detection entry**, which you do outside Notation. Deploy keeps the attachments when it changes the validator. Cloudflare refuses to delete a validator while an entry uses it, so detach it first.

## Delete a resource

Data classes can refer to a prompt topic, a data tag, a sensitivity level or another data class by its ID. A delete loses the ID, and a new resource gets another one. Cloudflare doesn't document what happens to the data classes that still have the old ID. Deploy and [`notation destroy`](../../cli/destroy.md) therefore ask you to approve these deletes.

## Resources that already exist

Deploy never searches for an existing resource to take over. If a deploy stops while it creates one, the next deploy creates it again and prints a warning. The account can then have two of them. Delete the one that Notation doesn't know about in the Cloudflare dashboard. See [Recovery](../../core/recovery.md).

## Reference

Every function derives `AccountId` from `CLOUDFLARE_ACCOUNT_ID`, and takes a required `id`, the resource ID in state, of 1 to 64 bytes. None of these resources can move to another account, so deploy refuses a change to it.

`dlp_custom_prompt_topic(options: DLPCustomPromptTopicOptions) -> DLPCustomPromptTopic` declares `cloudflare/dlp/DLPCustomPromptTopic`. `custom_prompt_topic_id()` returns its ID:

| Option | Description |
| :--- | :--- |
| `topic_name` | Required name |
| `topic` | Required topic of 2 to 50 characters |
| `description` | Required description |
| `enabled` | Required. Whether the topic is on |
| `profile_id` | Immutable ID of a custom profile |

`dlp_data_tag(options: DLPDataTagOptions) -> DLPDataTag` declares `cloudflare/dlp/DLPDataTag`. `data_tag_id()` returns its ID:

| Option | Description |
| :--- | :--- |
| `category_id` | Required, immutable ID of the category |
| `data_tag_name` | Required name |
| `description` | Required description |

`dlp_sensitivity_level(options: DLPSensitivityLevelOptions) -> DLPSensitivityLevel` declares `cloudflare/dlp/DLPSensitivityLevel`. `sensitivity_level_id()` returns its ID:

| Option | Description |
| :--- | :--- |
| `sensitivity_group_id` | Required, immutable ID of the group |
| `sensitivity_level_name` | Required name |
| `description` | Required description |

`dlp_data_class(options: DLPDataClassOptions) -> DLPDataClass` declares `cloudflare/dlp/DLPDataClass`. `data_class_id()` returns its ID:

| Option | Description |
| :--- | :--- |
| `data_class_name` | Required name |
| `expression` | Required rule |
| `data_tags` | Required list of data tag IDs |
| `sensitivity_levels` | Required list of levels, each with a `group_id` and a `level_id` |
| `description` | Required description |

`dlp_email_rule(options: DLPEmailRuleOptions) -> DLPEmailRule` declares `cloudflare/dlp/DLPEmailRule`. `email_rule_id()` returns its ID:

| Option | Description |
| :--- | :--- |
| `email_rule_name` | Required name |
| `action` | Required. `.Block` as `action`, and an optional `message` |
| `conditions` | Required list. `selector` is `.DLPProfiles`, `.Recipients` or `.Sender`. `operator` is `.InList`, `.NotInList`, `.MatchRegex` or `.NotMatchRegex`. Wrap `value` in `notation.value` |
| `enabled` | Required. Whether the rule is on |
| `description` | Required description |

`dlp_proximity_word_validator(options: DLPProximityWordValidatorOptions) -> DLPProximityWordValidator` declares `cloudflare/dlp/DLPProximityWordValidator`. `proximity_word_validator_id()` returns its ID:

| Option | Description |
| :--- | :--- |
| `validator_name` | Required name of at most 50 characters |
| `words` | Required list of at most 100 words, each with a `word` and a `weight`, which is `.Strong`, `.Moderate` or `.Weak` |

An account can have 100 validators of all kinds together. Cloudflare checks the limits on lengths and lists when you deploy.
