# Email Security

Cloudflare Email Security scans the mail that arrives for your domains and gives each message a verdict, such as Spam or Malicious. Notation manages the policies that change these verdicts.

> **These resources are Untested.** Email Security is a paid product that Notation's test account doesn't have, so the resources only follow Cloudflare's documentation. Deploy refuses any change that would replace one of them, even with `--override-loss-protection`. You can still change them in place or destroy them.

| Function | Declares | Status |
| :--- | :--- | :--- |
| `email_security_allow_policy` | An exception that lets mail through | **Untested** |
| `email_security_blocked_sender` | A sender whose mail is always malicious | **Untested** |
| `email_security_trusted_domain` | A domain that looks suspicious but isn't | **Untested** |
| `email_security_sending_domain_restriction` | A partner domain that must send with TLS | **Untested** |
| `email_security_url_ignore_pattern` | Links that Email Security doesn't rewrite | **Untested** |

Add the protected domains, the content policies and the impersonation registry in the Cloudflare dashboard.

Deploying these resources requires `CLOUDFLARE_ACCOUNT_ID` and a `CLOUDFLARE_API_TOKEN` with the **Cloud Email Security: Write** permission on the account (see [Cloudflare Overview](./overview.md)). It isn't known whether Cloudflare refuses a second entry with the same pattern, so check the dashboard for existing entries first.

## Declare policies

Call the functions inside an infrastructure function that `needs { notation.cloudflare.Infra }`:

```blood [infra/email.blood]
pub fn declare_email() needs { notation.cloudflare.Infra } {
    let _ = notation.cloudflare.email_security_allow_policy(
        id: "partner-news",
        pattern: "news@partner.example",
        pattern_type: .EMAIL,
        is_regex: false,
        is_acceptable_sender: true,
        is_trusted_sender: false,
        is_exempt_recipient: false,
        verify_sender: true,
    )
    let _ = notation.cloudflare.email_security_blocked_sender(
        id: "scam-shop",
        pattern: "scam-shop.example",
        pattern_type: .DOMAIN,
        is_regex: false,
    )
    let _ = notation.cloudflare.email_security_trusted_domain(
        id: "sister-shop",
        pattern: "sh0p.example",
        is_regex: false,
        is_similarity: true,
        is_recent: false,
    )
    let _ = notation.cloudflare.email_security_sending_domain_restriction(
        id: "bank",
        domain_name: "bank.example",
        exclude: ["legacy.bank.example"],
        comments: "Contract with the bank",
    )
    let _ = notation.cloudflare.email_security_url_ignore_pattern(
        id: "own-links",
        pattern: "^https://shop\\.example\\.com/",
        comments: "Links to our own shop",
    )
}
```

- **The allow policy** sets one of `is_acceptable_sender`, `is_trusted_sender` and `is_exempt_recipient` to `true`. An acceptable sender only skips the Spam, Spoof and Bulk verdicts. The other two skip **every check**. Without `verify_sender`, an attacker can forge the address and use the policy too.
- **The trusted domain** can have a name like yours with `is_similarity`, and can be newly registered with `is_recent`.
- **The sending domain restriction** drops the mail from the domain that arrives without TLS, except from the subdomains in `exclude`.

## Policies that expire

An allow policy and a blocked sender take an optional `expires_at`, which is a time in the future such as `"2027-06-01T00:00:00Z"`. Email Security ignores the policy after that time and deletes it 90 days later. **Remove an expired policy from your code.** Otherwise, deploy tries to create it again after Cloudflare deletes it, and Cloudflare refuses a time in the past.

## Change or delete

Deploy changes these resources in place. It deletes them without asking you to approve a loss, because you can create them again. A delete still changes what happens to your mail.

## Reference

Each function returns a value with an [output](../../core/outputs-and-contributions.md) for the ID that Cloudflare assigns:

| Function | Output |
| :--- | :--- |
| `email_security_allow_policy` | `allow_policy_id()` |
| `email_security_blocked_sender` | `blocked_sender_id()` |
| `email_security_trusted_domain` | `trusted_domain_id()` |
| `email_security_sending_domain_restriction` | `sending_domain_restriction_id()` |
| `email_security_url_ignore_pattern` | `url_ignore_pattern_id()` |

`pattern_type` is `.EMAIL`, `.DOMAIN` or `.IP`. `comments` is at most 1,024 characters. It is optional for an allow policy, a blocked sender and a trusted domain. Keep the pattern of a URL ignore pattern to 512 characters, because Cloudflare's documentation gives both 512 and 1,024 as the limit.

An allow policy also accepts `is_sender`, `is_spoof` and `is_recipient`. Don't use them. Cloudflare's support for them ended on July 1, 2026.
