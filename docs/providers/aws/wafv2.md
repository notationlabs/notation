# AWS WAF

An API key of AWS WAF lets the JavaScript of your website show the CAPTCHA puzzles of AWS WAF.

> **This resource is Untested.** It only follows AWS's documentation. Try it on a stage without production traffic first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) it, even with `--override-loss-protection`. You can still destroy it.

| Class | Manages | Status |
| :--- | :--- | :--- |
| [`WAFV2APIKey`](#api-key) | A key for the CAPTCHA JavaScript API | **Untested** |

AWS WAF is an [optional service](./overview.md#optional-services), so install its package first:

```sh [Terminal]
@pm.add("@notation/blueprints-aws-wafv2")
```

## API key

Import the class from the path of the service, `@notation/aws/resources/wafv2`:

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

## Reference

| Parameter | Description |
| :--- | :--- |
| `Scope` | Required. `"REGIONAL"` or `"CLOUDFRONT"`. Can't change |
| `TokenDomains` | Required. 1 to 5 domains, such as `"example.com"`. Can't change |

Deploy needs the permissions `CreateAPIKey`, `ListAPIKeys` and `DeleteAPIKey` of `wafv2`.
