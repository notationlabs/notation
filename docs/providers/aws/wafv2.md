# AWS WAF

AWS WAF filters the requests to your website. These resources are the lists of addresses and patterns that its rules use, and a key that lets your JavaScript show the CAPTCHA puzzles of AWS WAF.

> **These resources are Untested.** They only follow AWS's documentation. Try them on a stage without production traffic first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) one of them, even with `--override-loss-protection`. You can still destroy them.

| Class                                        | Manages                              | Status       |
| :------------------------------------------- | :----------------------------------- | :----------- |
| [`WAFV2APIKey`](#api-key)                    | A key for the CAPTCHA JavaScript API | **Untested** |
| [`WAFV2IPSet`](#ip-set)                      | A list of IP address ranges          | **Untested** |
| [`WAFV2RegexPatternSet`](#regex-pattern-set) | A list of regular expressions        | **Untested** |

AWS WAF is an [optional service](./overview.md#optional-services), so install its package first:

```sh [Terminal]
@pm.add("@notation/blueprints-aws-wafv2")
```

Import the classes from the path of the service, `@notation/aws/resources/wafv2`.

Notation doesn't manage web ACLs or rule groups. Create them outside Notation, and give their rules the ARN of a set.

## API key

```ts [infra/captcha.ts]
import { WAFV2APIKey } from "@notation/aws/resources/wafv2";

export const captchaKey = new WAFV2APIKey("captcha-key", {
  config: {
    Scope: "REGIONAL",
    TokenDomains: ["shop.example.com"],
  },
});
```

Use the output `APIKey` in your client code. The key is encrypted and made for browsers, so it isn't a secret. Notation stores it in state as plain text.

**AWS WAF can't change a key.** To change the domains, declare another key with another ID, move your client code to it, then remove the old one. AWS WAF can accept a deleted key for up to 24 hours.

A `"REGIONAL"` key works only in its own region. For a `"CLOUDFRONT"` key, set `AWS_REGION` to `us-east-1`. All AWS resources of a stage use the same region, so the key might need its own stage.

Deploy only checks that the key still exists. It can't see whether its domains differ from your code. If a deploy stops while it creates a key, look for an extra key in AWS WAF before you deploy again.

### Parameters of an API key

| Parameter      | Description                                                     |
| :------------- | :-------------------------------------------------------------- |
| `Scope`        | Required. `"REGIONAL"` or `"CLOUDFRONT"`. Can't change          |
| `TokenDomains` | Required. 1 to 5 domains, such as `"example.com"`. Can't change |

## IP set

```ts [infra/firewall.ts]
import { WAFV2IPSet } from "@notation/aws/resources/wafv2";

export const office = new WAFV2IPSet("firewall:office", {
  config: {
    Name: "shop-office",
    Scope: "REGIONAL",
    IPAddressVersion: "IPV4",
    Addresses: ["203.0.113.0/24", "198.51.100.7/32"],
  },
});
```

Write each address as a range, such as `/32` for a single IPv4 address. AWS WAF doesn't accept `/0`. An empty list is allowed.

## Regex pattern set

```ts [infra/firewall.ts]
import { WAFV2RegexPatternSet } from "@notation/aws/resources/wafv2";

export const scanners = new WAFV2RegexPatternSet("firewall:scanners", {
  config: {
    Name: "shop-scanners",
    Scope: "REGIONAL",
    RegularExpressionList: [{ RegexString: "^/wp-admin" }],
  },
});
```

### What both sets have in common

- `Name`, `Scope` and `IPAddressVersion` can't change. `Addresses`, `RegularExpressionList`, `Description` and `Tags` can. Deploy fails if the name already exists.
- Each update sends the whole list, so AWS removes an entry that isn't in your code. A change can take several minutes to apply everywhere.
- The output `ARN` goes in a rule. As for an API key, `"CLOUDFRONT"` needs the region `us-east-1`.
- **Remove a set from all rules before you destroy it.** AWS usually refuses to delete a set in use, but says that it can miss a use in rare cases.

## Permissions

Deploy needs these permissions of `wafv2`:

| Resource          | Permissions                                                                                     |
| :---------------- | :---------------------------------------------------------------------------------------------- |
| API key           | `CreateAPIKey`, `ListAPIKeys`, `DeleteAPIKey`                                                   |
| IP set            | `CreateIPSet`, `GetIPSet`, `UpdateIPSet`, `DeleteIPSet`                                         |
| Regex pattern set | `CreateRegexPatternSet`, `GetRegexPatternSet`, `UpdateRegexPatternSet`, `DeleteRegexPatternSet` |
| Both sets         | `ListTagsForResource`, `TagResource`, `UntagResource`                                           |
