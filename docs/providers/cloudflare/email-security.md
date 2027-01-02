# Email Security

Cloudflare Email Security scans the mail that arrives for your domains and gives each message a verdict, such as Spam or Malicious. Cloudflare calls the verdict a disposition. Notation manages the domains that Email Security protects and the policies that change its verdicts.

> **These resources are Untested.** Email Security is a paid product that Notation's test account doesn't have, so the resources only follow Cloudflare's documentation. Try them on a domain without important mail first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) one of them, even with `--override-loss-protection`. You can still change them in place or destroy them.

| Class | Manages | Status |
| :--- | :--- | :--- |
| [`EmailSecurityDomain`](#domain) | A domain whose mail is scanned | **Untested** |
| [`EmailSecurityAllowPolicy`](#allow-policy) | An exception that lets mail through | **Untested** |
| [`EmailSecurityBlockedSender`](#blocked-sender) | A sender whose mail is always malicious | **Untested** |
| [`EmailSecurityContentPolicy`](#content-policy) | Words in a message that make it malicious | **Untested** |
| [`EmailSecurityTrustedDomain`](#trusted-domain) | A domain that looks suspicious but isn't | **Untested** |
| [`EmailSecuritySendingDomainRestriction`](#sending-domain-restriction) | A partner domain that must send with TLS | **Untested** |
| [`EmailSecurityUrlIgnorePattern`](#url-ignore-pattern) | Links that Email Security doesn't rewrite | **Untested** |

Deploying these resources requires `CLOUDFLARE_ACCOUNT_ID` and a `CLOUDFLARE_API_TOKEN` with the **Cloud Email Security: Write** permission on the account (see [Cloudflare Overview](./overview.md)).

It isn't known whether Cloudflare refuses a second entry with the same domain or pattern. Check the dashboard for existing entries before the first deploy. Notation doesn't manage the impersonation registry. Add its entries in the dashboard.

## Domain

This domain sends its mail through Cloudflare, which scans it and passes it on to the real mail server:

```ts [infra/email.ts]
import { emailSecurity } from "@notation/cloudflare/resources";

export const shopMail = new emailSecurity.EmailSecurityDomain("domain:shop", {
  config: {
    DomainName: "shop.example.com",
    AllowedDeliveryModes: ["DIRECT"],
    Transport: "mx.mail-provider.example", // ← the server that gets the scanned mail
    DropDispositions: ["MALICIOUS"],
    IpRestrictions: [], // ← see below
    Regions: ["GLOBAL"],
    RequireTlsInbound: true,
    RequireTlsOutbound: true,
  },
});
```

`IpRestrictions` lists the address ranges that can send mail to the domain, and Cloudflare rejects mail from any other address. An empty list should accept mail from everywhere, but Cloudflare doesn't say so. Send a test message before you rely on it.

Cloudflare then checks that you own the domain. A domain in your Cloudflare account or a connected mail integration proves it. Otherwise, copy the TXT record that the dashboard shows to your DNS. Deploy doesn't wait for the check.

Deploy changes every parameter in place except `DomainName`, which it refuses to change. Each update sends the whole configuration. If you remove an optional parameter from your code, the update resets it. **An update also resets an optional parameter that someone set outside Notation**, such as the integration, if your code doesn't have it.

> **If you delete the domain, Email Security stops scanning its mail, and Cloudflare can't undo that.** Deploy and [`notation destroy`](../../cli/destroy.md) ask you to approve the delete. If mail reaches you through Cloudflare, point the MX records of the domain at your own mail server first.

## Allow policy

An allow policy exempts the messages that match a pattern. This policy stops Email Security from marking a partner's newsletters as spam:

```ts [infra/email.ts]
export const partnerNews = new emailSecurity.EmailSecurityAllowPolicy(
  "allow:partner-news",
  {
    config: {
      Pattern: "news@partner.example",
      PatternType: "EMAIL",
      IsRegex: false,
      IsAcceptableSender: true,
      IsTrustedSender: false,
      IsExemptRecipient: false,
      VerifySender: true, // ← ignores mail that only pretends to be from the partner
      Comments: "Weekly newsletter of our partner",
    },
  },
);
```

Set one of these parameters to `true` and the others to `false`:

| Parameter | Skips |
| :--- | :--- |
| `IsAcceptableSender` | The Spam, Spoof and Bulk verdicts for mail from the sender |
| `IsTrustedSender` | **Every check** of mail from the sender |
| `IsExemptRecipient` | **Every check** of mail to the recipient |

Without `VerifySender`, an attacker can forge the sender's address and use the policy too. Cloudflare refuses a pattern that is one of your own protected domains.

### Policies that expire

Allow policies, blocked senders and content policies take an optional `ExpiresAt`, which is a time in the future such as `"2027-06-01T00:00:00Z"`. Email Security ignores the policy after that time and deletes it 90 days later.

**Remove an expired policy from your code.** Otherwise, deploy tries to create it again after Cloudflare deletes it, and Cloudflare refuses a time in the past.

**An update can undo a limit that someone set in the dashboard.** Each update sends all the settings in your code, so it replaces an earlier `ExpiresAt` or a narrower `Pattern` that someone set. If you also changed the code of the resource, plan doesn't show this. If someone added an `ExpiresAt` to an allow policy or a blocked sender, and your code doesn't have it, an update keeps it. An update of a content policy removes it. But if a deploy that adds `ExpiresAt` fails, and you then remove it from your code, the next deploy also removes the time that someone else set. The policy then never ends. See [Changes that an update can undo](../../core/reconciliation.md#changes-that-an-update-can-undo).

## Blocked sender

Every message from a blocked sender gets the Malicious verdict:

```ts [infra/email.ts]
export const scamShop = new emailSecurity.EmailSecurityBlockedSender(
  "block:scam-shop",
  {
    config: {
      Pattern: "scam-shop.example",
      PatternType: "DOMAIN",
      IsRegex: false,
    },
  },
);
```

With `IsRegex: true`, `Pattern` is a Java regular expression. Cloudflare compares it with the addresses of the sender, the IP address and the name of the sending server.

## Content policy

A content policy gives the Malicious verdict to messages whose subject or body matches a regular expression. It needs an Enterprise plan of Email Security.

```ts [infra/email.ts]
export const giftCards = new emailSecurity.EmailSecurityContentPolicy(
  "content:gift-cards",
  {
    config: {
      PolicyName: "Gift card requests",
      Pattern: "buy .{1,20} gift cards",
      Targets: ["SUBJECT", "BODY"],
      Enabled: true,
      Notes: "Staff got these messages in the name of the manager",
    },
  },
);
```

## Trusted domain

Email Security suspects new domains, and domains with a name like yours. A trusted domain turns off one or both of these checks:

```ts [infra/email.ts]
export const sisterShop = new emailSecurity.EmailSecurityTrustedDomain(
  "trust:sister-shop",
  {
    config: {
      Pattern: "sh0p.example",
      IsRegex: false,
      IsSimilarity: true, // ← the name can look like ours
      IsRecent: false, // ← but a new registration is still suspicious
    },
  },
);
```

## Sending domain restriction

A sending domain restriction requires TLS for the mail of a partner. **Email Security drops the partner's mail that arrives without TLS:**

```ts [infra/email.ts]
export const bankTls = new emailSecurity.EmailSecuritySendingDomainRestriction(
  "tls:bank",
  {
    config: {
      DomainName: "bank.example",
      Exclude: ["legacy.bank.example"], // ← can still send without TLS
      Comments: "Contract with the bank",
    },
  },
);
```

To require TLS for the mail of every sender, set `RequireTlsInbound` on your [domain](#domain) instead.

## URL ignore pattern

Email Security can rewrite the links in a message, so that Cloudflare checks a link when someone opens it. A URL ignore pattern leaves the matching links as they are. Rewriting only works for domains that receive their mail through Cloudflare.

```ts [infra/email.ts]
export const ownLinks = new emailSecurity.EmailSecurityUrlIgnorePattern(
  "links:shop",
  {
    config: {
      Pattern: "^https://shop\\.example\\.com/",
      Comments: "Links to our own shop",
    },
  },
);
```

Use at most 512 characters. Cloudflare's documentation gives both 512 and 1,024 as the limit.

## Change or delete

Deploy changes the policies in place and sets back a value from your code that someone changed in the dashboard. It doesn't notice a value that someone sets for a parameter that isn't in your code.

Apart from the domain, deploy deletes these resources without asking you to approve a loss, because you can create them again. A delete still changes what happens to your mail. Without a blocked sender, for example, Email Security judges its messages like any others.

`CLOUDFLARE_ACCOUNT_ID` can't change for a deployed resource. Set it back, or deploy to another stage.

## Reference

The classes are in the namespace `emailSecurity` and have the type `cloudflare/email-security/<class>`. They derive `AccountId` from `CLOUDFLARE_ACCOUNT_ID`.

`EmailSecurityDomain` outputs `DomainId`:

| Parameter | Description |
| :--- | :--- |
| `DomainName` | Required, immutable domain |
| `AllowedDeliveryModes` | Required list of `"DIRECT"`, `"BCC"`, `"JOURNAL"`, `"API"` or `"RETRO_SCAN"` |
| `DropDispositions` | Required list of the verdicts whose mail isn't delivered. `"MALICIOUS"`, `"MALICIOUS-BEC"`, `"SUSPICIOUS"`, `"SPOOF"`, `"SPAM"`, `"BULK"`, `"ENCRYPTED"`, `"EXTERNAL"`, `"UNKNOWN"` or `"NONE"` |
| `IpRestrictions` | Required list of at most 100 IP ranges that can send to the domain. Cloudflare rejects mail from outside the ranges. It doesn't document the effect of an empty list |
| `Regions` | Required list of where Cloudflare processes the mail. `"GLOBAL"`, `"AU"`, `"DE"`, `"IN"` or `"US"` |
| `RequireTlsInbound`, `RequireTlsOutbound` | Required. Whether the mail needs TLS on its way to and from Cloudflare |
| `Transport` | Host name of your mail server, for the mode `"DIRECT"` |
| `LookbackHops` | How many servers receive the mail up to Email Security, from 1 to 20. `1` means that Email Security is the first |
| `IntegrationId` | ID of the integration that authorizes the domain |
| `Folder` | `"AllItems"` or `"Inbox"`, for the mode `"API"` |

`EmailSecurityAllowPolicy` outputs `AllowPolicyId`, and `EmailSecurityBlockedSender` outputs `BlockedSenderId`:

| Parameter | Description |
| :--- | :--- |
| `Pattern` | Required pattern of 1 to 1,024 characters |
| `PatternType` | Required. `"EMAIL"`, `"DOMAIN"` or `"IP"` |
| `IsRegex` | Required. Whether the pattern is a regular expression |
| `IsAcceptableSender`, `IsTrustedSender`, `IsExemptRecipient`, `VerifySender` | Allow policy only. Required booleans |
| `Comments` | Optional note of at most 1,024 characters |
| `ExpiresAt` | Optional time in the future |

An allow policy also accepts `IsSender`, `IsSpoof` and `IsRecipient`. **Don't use them.** Cloudflare's support for them ended on July 1, 2026.

`EmailSecurityContentPolicy` outputs `ContentPolicyId`:

| Parameter | Description |
| :--- | :--- |
| `PolicyName` | Required name of 1 to 256 characters |
| `Pattern` | Required regular expression of 1 to 2,048 characters. A `{n,m}` can have at most 50 repetitions |
| `Targets` | Required list of `"SUBJECT"`, `"BODY"` or both |
| `Enabled` | Required. Whether the policy is active |
| `Notes` | Required note of at most 4,096 characters |
| `ExpiresAt` | Optional time in the future |

`EmailSecurityTrustedDomain` outputs `TrustedDomainId`:

| Parameter | Description |
| :--- | :--- |
| `Pattern` | Required domain or regular expression of 1 to 1,024 characters |
| `IsRegex` | Required. Whether the pattern is a regular expression |
| `IsRecent` | Required. Whether to accept a domain that was registered recently |
| `IsSimilarity` | Required. Whether to accept a domain with a name like yours |
| `Comments` | Optional note of at most 1,024 characters |

`EmailSecuritySendingDomainRestriction` outputs `SendingDomainRestrictionId`. Every parameter is required:

| Parameter | Description |
| :--- | :--- |
| `DomainName` | Domain that must send with TLS |
| `Exclude` | List of subdomains that can send without TLS |
| `Comments` | Note of at most 1,024 characters |

`EmailSecurityUrlIgnorePattern` outputs `UrlIgnorePatternId`. Its `Pattern` and `Comments` are both required.
