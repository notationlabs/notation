# Pages

Cloudflare Pages hosts websites. Each Pages project has an address on `pages.dev`, and can have custom domains. Notation manages the custom domains, but not the projects.

> `PagesDomain` is **Untested**. It only follows Cloudflare's documentation. Try it on a hostname without production traffic first. Plan and deploy refuse any change that would [replace](../../core/reconciliation.md#replacement) a domain, even with `--override-loss-protection`. You can still destroy it.

Deploying a domain requires `CLOUDFLARE_ACCOUNT_ID` and a `CLOUDFLARE_API_TOKEN` with the **Pages Write** permission on the account (see [Cloudflare Overview](./overview.md)).

## Custom domain

Declare a domain with `pages.PagesDomain` from `@notation/cloudflare/resources`. This one attaches `www.example.com` to the existing project `shop`:

```ts [infra/website.ts]
import { pages } from "@notation/cloudflare/resources";

export const shopDomain = new pages.PagesDomain("domain:shop", {
  config: { ProjectName: "shop", DomainName: "www.example.com" },
});
```

**The domain also needs a DNS record**, which Cloudflare doesn't create. Point a `CNAME` record at the project's `pages.dev` address, for example with a [`DNSRecord`](./dns.md). An apex domain such as `example.com` needs a zone in the same Cloudflare account.

Cloudflare then checks the domain and issues a certificate. **Deploy doesn't wait for that**, so look at the status in the Cloudflare dashboard before you send visitors to the domain.

## Change or delete a domain

Cloudflare can't change a domain, so deploy refuses a new `ProjectName` or `DomainName`. Remove the domain and deploy, then declare it again with the new values. The website isn't available at the domain in between.

Deploy deletes a domain without asking when you remove it from your code. The website stays available at its other addresses. Remove the `CNAME` record too.

Deploy never takes over an existing domain. If a deploy stops while it attaches one, the next deploy can't tell who attached it and refuses too. Check the domain in Cloudflare, and remove it there only if it is yours.

## Reference

`pages.PagesDomain` (`cloudflare/pages/PagesDomain`) derives `AccountId` from `CLOUDFLARE_ACCOUNT_ID` and accepts these config parameters:

| Parameter | Description |
| :--- | :--- |
| `ProjectName` | Required, immutable name of the Pages project |
| `DomainName` | Required, immutable hostname, such as `www.example.com` |
