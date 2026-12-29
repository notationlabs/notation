# Flagship

Cloudflare Flagship is a feature flag service. A Flagship app contains feature flags. Your code asks Flagship for the value of a flag, and Flagship chooses the value by the flag's rules. Notation manages both the apps and the flags.

Deploying them requires `CLOUDFLARE_ACCOUNT_ID` and a `CLOUDFLARE_API_TOKEN` with the **Flagship Write** permission on the account (see [Cloudflare Overview](./overview.md)).

## Declare an app and a flag

Declare an app with `flagship.FlagshipApp` and a flag with `flagship.FlagshipFlag`, both from `@notation/cloudflare/resources`. This flag turns on a new checkout for the staff of a shop, and for a tenth of the other customers:

```ts [infra/flags.ts]
import { deployment } from "@notation/core";
import { flagship } from "@notation/cloudflare/resources";

const { app, stage } = deployment();

export const shopFlags = new flagship.FlagshipApp("app:shop", {
  config: { AppName: `${app}--${stage}--shop` },
});

export const newCheckout = new flagship.FlagshipFlag("flag:new-checkout", {
  config: {
    Key: "new-checkout",
    Enabled: true,
    Variations: { on: true, off: false },
    DefaultVariation: "off", // ← served when no rule matches
    Rules: [
      {
        priority: 1,
        conditions: [
          { attribute: "email", operator: "ends_with", value: "@example.com" },
        ],
        serve_variation: "on",
      },
      {
        priority: 2,
        conditions: [], // ← matches everyone
        serve_variation: "on",
        rollout: { percentage: 10 },
      },
    ],
  },
  dependencies: { app: shopFlags },
});
```

Put the app and stage in `AppName`, so that you can tell the Flagship apps of your stages apart. Cloudflare accepts several apps with the same name.

Cloudflare gives each app an ID, which is the output `AppId`. A Worker's `flagship` binding names the app by this ID. Notation can't add that binding to a Worker yet.

## Variations

A variation is a named value that the flag can serve. All variations of a flag have the same type: booleans, strings, numbers, or JSON objects and arrays. Each value can be at most 10,240 bytes as JSON.

`DefaultVariation` is the name of the variation that the flag serves when no rule matches. A flag with `Enabled: false` ignores its rules and also serves `DefaultVariation`. **OpenFeature's OFREP routes are an exception**: they return no value for a disabled flag, so an OFREP client uses the default in its own code.

## Rules

To evaluate a flag, your code sends a context, such as `{ targetingKey: "u-42", email: "ana@example.com" }`. A rule matches when all of its `conditions` match the context. Of the rules that match, the one with the lowest `priority` decides, whatever their order in `Rules`. A rule without conditions matches every context, so it needs a higher `priority` number than each rule with conditions.

A condition compares an `attribute` of the context with a `value`:

| `operator` | `value` |
| :--- | :--- |
| `"equals"`, `"not_equals"` | A string, number or boolean |
| `"contains"`, `"starts_with"`, `"ends_with"` | The text to look for |
| `"in"`, `"not_in"` | A list, such as `["NZ", "AU"]` |
| `"has"`, `"not_has"` | An entry of the attribute, which must be a list |
| `"greater_than"`, `"less_than"`, `"greater_than_or_equals"`, `"less_than_or_equals"` | A number, or an ISO 8601 date with its time, such as `"2026-01-31T09:00:00Z"` |

- **A missing attribute never matches**, not even with `"not_equals"` or `"not_in"`.
- **A path with dots**, such as `user.plan`, reads a nested attribute.
- **`case_sensitive: false`** ignores the case of strings. The operators in the last row don't accept it.
- **Cloudflare accepts any string for the operators in the last row**, but a string such as `"abc"` never matches.

To match any of several conditions, join them in a group. Groups can be nested five deep:

```ts
conditions: [
  {
    logical_operator: "OR", // ← or "AND"
    clauses: [
      { attribute: "plan", operator: "equals", value: "pro" },
      { attribute: "country", operator: "in", value: ["NZ", "AU"] },
    ],
  },
],
```

### Roll out to a part

A `rollout` serves the rule's variation to a `percentage` of the contexts that match. The other contexts go on to the next rule. Flagship chooses by the attribute `targetingKey`, or by the one that you name in `attribute`, so the same user keeps the same variation. When you raise the percentage, the users who already had the variation keep it.

**A context without that attribute gets a random choice in each evaluation.**

To split users between variations, give each rule the sum of the percentages so far. These rules serve `a` to 20%, `b` to the next 30%, and leave the rest to `DefaultVariation`:

```ts
Rules: [
  { priority: 1, conditions: [], serve_variation: "a", rollout: { percentage: 20 } },
  { priority: 2, conditions: [], serve_variation: "b", rollout: { percentage: 50 } }, // ← 20 + 30
],
```

## Public flags

With `Public: true`, anyone who knows the IDs of the account and the app, and the flag's key, can evaluate the flag without credentials. The answer includes the flag's `Metadata`, so don't put anything private in it.

## Change a flag

Deploy changes a flag in place, except for its key and its app. Evaluations can return the old value for a while. Cloudflare documents up to 30 seconds, and it can take longer.

**Deploy sets back a flag that someone changed outside Notation**, for example one that was switched off in the dashboard. `notation plan` shows the difference. If you switch a flag off by hand, also set `Enabled: false` in your code before the next deploy.

A new `Key`, or another app, replaces the flag. Deploy creates the new flag, then deletes the old one. Code that still evaluates the old key then gets the default value in that code. To avoid this, use a second flag:

1. Declare another `FlagshipFlag` with a new ID and the new key, and deploy.
2. Change your code to evaluate the new key.
3. Remove the old flag from your infrastructure code, and deploy.

## Change an app

When `AppName` changes, deploy renames the app in place. The app keeps its ID and its flags.

`notation plan` finds an app that was renamed or deleted outside Notation. The next deploy sets the name back, or creates a new app with the flags in your code. The new app has another ID.

`notation plan` doesn't show flags that aren't in your code, and deploy leaves them as they are.

A change to `CLOUDFLARE_ACCOUNT_ID` always fails, because an app can't move to another account. Set it back, or deploy to another stage.

## Delete a flag or an app

Deploy deletes a flag or an app that you remove from your code, and [`notation destroy`](../../cli/destroy.md) deletes all of them. Code that still evaluates a deleted flag gets the default value in that code.

- **A flag** can be created again from your code, so deploy deletes it without asking you to approve a loss. Check the plan before you deploy.
- **An app** is deleted together with all of its flags, also those that aren't in your code. Deploy and destroy ask you to approve the loss of the flags first.

A replace of an app also deletes its flags, so `--replace` fails unless you also pass `--override-loss-protection` (see [`notation deploy`](../../cli/deploy.md)). Deploy then creates the flags in your code again in the new app.

Cloudflare refuses to delete an app while a Worker binds it, and the error names the Worker. Cloudflare checks the latest version that you uploaded of each Worker, even if you haven't deployed that version. Upload a version without the binding, or delete the Worker, then run the command again.

**Cloudflare doesn't check older versions**, even if one of them is still deployed. If the latest version doesn't bind the app, Cloudflare deletes the app, and the deployed Worker then gets the default value in its code for every flag.

## Apps and flags that already exist

**An app.** Apps can share a name, so deploy doesn't look for an existing app. It creates another one, and leaves the existing app as it is.

When a deploy stops while it creates an app, the next deploy creates the app again and prints a warning. The account can then have two apps with the name. Delete the one whose ID isn't the `AppId` of your deployment.

**A flag.** Deploy fails when the app already has a flag with the key, and leaves that flag as it is. Give your flag another key, or delete the existing flag.

## Reference

### `FlagshipApp`

`flagship.FlagshipApp` (`cloudflare/flagship/FlagshipApp`) derives `AccountId` from `CLOUDFLARE_ACCOUNT_ID` and accepts this config parameter:

| Parameter | Description |
| :--- | :--- |
| `AppName` | Required name of 1 to 64 letters (`a-z`, `A-Z`), digits, `-` and `_`. It doesn't have to be unique |

The output `AppId` is the ID that Cloudflare gives the app. Read it with `.outputRef("AppId")`.

Cloudflare documents a limit of 5,000 flags and 25 MB for all flags of an app. Cloudflare accepts writes past the 25 MB, so keep an app below it yourself.

### `FlagshipFlag`

`flagship.FlagshipFlag` (`cloudflare/flagship/FlagshipFlag`) derives `AccountId` and `AppId` from its `app` dependency, a `FlagshipApp`. It accepts these config parameters:

| Parameter | Description |
| :--- | :--- |
| `Key` | Required, immutable name that your code evaluates the flag by. 1 to 64 letters (`a-z`, `A-Z`), digits, `-` and `_`, without `__proto__`. Unique in the app and case-sensitive |
| `Enabled` | Required. Whether the rules apply |
| `Variations` | Required values that the flag can serve, by name. A name has 1 to 64 letters, digits, `-` and `_` |
| `DefaultVariation` | Required name of a variation |
| `Rules` | Rules that choose another variation. Defaults to `[]` |
| `Description` | Note of at most 512 characters. Defaults to `""` |
| `Metadata` | Strings, numbers and booleans that evaluations return with the value. At most 32 entries and 2,048 bytes as JSON. Defaults to `{}` |
| `Public` | Whether the flag can be evaluated without credentials. Defaults to `false` |

Each entry of `Rules` has these members:

| Member | Description |
| :--- | :--- |
| `priority` | Required whole number of at least 1. Two rules can't have the same one |
| `conditions` | Required list of conditions and groups. An empty list matches every context |
| `serve_variation` | Required name of a variation |
| `rollout` | `percentage`, from 0 to 100 with at most two decimals, and an optional `attribute` |

An attribute has at most 64 characters, and a string to compare with has at most 256, except in a list.
