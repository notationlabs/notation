# Pages

Cloudflare Pages hosts static sites, and can run server code with Pages Functions. Notation manages a Pages project, which has the build settings, variables and bindings of a site, and its custom domains. It doesn't upload the site. Upload it with [Wrangler](https://developers.cloudflare.com/workers/wrangler/), or let Cloudflare build it from a Git repository.

Deploying a project or a domain requires `CLOUDFLARE_ACCOUNT_ID` and a `CLOUDFLARE_API_TOKEN` with the **Pages Write** permission on the account (see [Cloudflare Overview](./overview.md)). Cloudflare can refuse a new project during the first 48 hours that an account uses Pages.

## Declare a project

Declare a project with `pages.PagesProject` from `@notation/cloudflare/resources`. This project gives its Functions a variable and a KV namespace:

```ts [infra/site.ts]
import { kv, pages } from "@notation/cloudflare/resources";

const sessions = new kv.KVNamespace("kv:sessions", {
  config: { Title: "shop-sessions" },
});

export const site = new pages.PagesProject("project:shop", {
  config: {
    ProjectName: "shop-site",
    ProductionBranch: "main",
    DeploymentConfigs: {
      production: {
        compatibility_date: "2026-12-01",
        env_vars: {
          API_URL: { type: "plain_text", value: "https://api.example.com" },
        },
        kv_namespaces: {
          SESSIONS: { namespace_id: sessions.outputRef("NamespaceId") },
        },
      },
    },
  },
});
```

Then upload the site, such as with `wrangler pages deploy dist --project-name shop-site`. A change to `DeploymentConfigs` applies to later deployments of the site, so upload the site again after you change it.

Deploy fails if the account already has a project named `ProjectName`. It doesn't take the project over, because destroy would later delete it.

## Set variables and secrets

`env_vars` has the variables of builds and of Pages Functions. Set `type` to `"secret_text"` for a secret:

```ts
env_vars: {
  API_KEY: { type: "secret_text", value: process.env.API_KEY! },
}
```

State has a [hash](../../core/state.md#secret-values) of the value, and plans hide the value of every variable. You can also pass a credential of another resource, such as `token.credentials.Value` of an [`AccountToken`](./secrets.md). State then has only its version.

Cloudflare doesn't return the value of a secret. Deploy creates a secret again if someone deleted it, but it doesn't notice a changed value.

## Connect a Git repository

Set `Source` to let Cloudflare build the project when you push to a GitHub or GitLab repository. First give Cloudflare Pages access to the repository in the Cloudflare dashboard. `BuildConfig` has the build command and its directories.

You can change `Source` later, but you can't add it to a project that was created without it. Deploy doesn't notice when someone disconnects the repository. The live test doesn't cover `Source`.

## Change a project

Deploy changes `ProductionBranch`, `BuildConfig`, `DeploymentConfigs` and `Source` in place. It sets them back if someone changed them outside Notation.

Deploy ignores settings that your config doesn't have. Variables and bindings that you add in the dashboard or with Wrangler stay in the project.

**Deploy refuses to remove a setting, a variable or a binding.** Cloudflare keeps what an update leaves out, so the removed value would stay in use. Set it to another value instead.

Deploy also refuses a new `ProjectName` or `CLOUDFLARE_ACCOUNT_ID`, because the change needs a new project. Declare another project with a new ID, then remove the old one.

## Delete a project

Deploy deletes a project that you remove from your code, and [`notation destroy`](../../cli/destroy.md) deletes all of them. **Cloudflare permanently deletes all deployments of the project.** Both commands ask you to approve this first.

Before you delete a project, remove the `CNAME` records that point to it. Otherwise they keep pointing to a project that no longer exists.

A replace deletes the deployments too, so `--replace` fails unless you also pass `--override-loss-protection` (see [`notation deploy`](../../cli/deploy.md)).

If a deploy stops while it creates a project, the next deploy can fail because the project exists. Check that the interrupted deploy made the project and that it has no deployments that you need. Then delete it and deploy again.

## Add a custom domain

Declare a domain with `pages.PagesDomain` from `@notation/cloudflare/resources`. This one attaches `www.example.com` to the project `shop-site` from above:

```ts [infra/site.ts]
export const shopDomain = new pages.PagesDomain("domain:shop", {
  dependencies: { site }, // ← creates the project before the domain
  config: { ProjectName: "shop-site", DomainName: "www.example.com" },
});
```

**The domain also needs a DNS record**, which Cloudflare doesn't create. Point a `CNAME` record at the project's `pages.dev` address, for example with a [`DNSRecord`](./dns.md). An apex domain such as `example.com` needs a zone in the same Cloudflare account.

Cloudflare then checks the domain and issues a certificate. **Deploy doesn't wait for that**, so look at the status in the Cloudflare dashboard before you send visitors to the domain.

### Change or delete a domain

Cloudflare can't change a domain, so a new `ProjectName` or `DomainName` needs a [replacement](../../core/reconciliation.md#replacement). **Deploy refuses to replace a domain**, because it would detach the old one first. The website isn't available at the domain until Cloudflare has checked the new one and issued a certificate.

- To use another hostname, declare it as a second `PagesDomain` and deploy. Remove the first one when the second one works.
- To move the hostname to another project, pass [`--override-loss-protection`](../../cli/deploy.md) when the website can be unavailable for a while.

Deploy deletes a domain without asking when you remove it from your code. The website stays available at its other addresses. Remove the `CNAME` record too.

Deploy never takes over an existing domain. If a deploy stops while it attaches one, the next deploy can't tell who attached it and refuses too. Check the domain in Cloudflare, and remove it there only if it is yours.

The live test attaches a domain without a DNS record, checks that deploy refuses to replace it, and deletes it. It doesn't cover the certificate, or requests to the domain.

## Reference

### `PagesProject`

`pages.PagesProject` (`cloudflare/pages/PagesProject`) derives `AccountId` from `CLOUDFLARE_ACCOUNT_ID` and accepts these config parameters:

| Parameter | Description |
| :--- | :--- |
| `ProjectName` | Required, immutable name of lowercase letters, digits and hyphens. It can't start with a hyphen |
| `ProductionBranch` | Required. The Git branch whose deployments go to production |
| `BuildConfig` | `build_command`, `destination_dir`, `root_dir` and `build_caching` |
| `DeploymentConfigs` | The settings of `preview` and `production` deployments, as below |
| `Source` | The Git repository: its `type`, `"github"` or `"gitlab"`, and its `config`. Every member of `config` is required |

`preview` and `production` of `DeploymentConfigs` accept the same optional members:

| Member | Description |
| :--- | :--- |
| `env_vars` | Variables and secrets by name, each `{ type, value }` |
| `compatibility_date`, `compatibility_flags`, `always_use_latest_compatibility_date` | The runtime version of Pages Functions |
| `build_image_major_version` | The version of Cloudflare's build image |
| `fail_open`, `limits`, `placement`, `usage_model` | How Pages Functions run |
| `kv_namespaces`, `durable_object_namespaces` | Bindings by name, each `{ namespace_id }` |
| `d1_databases`, `hyperdrive_bindings` | Bindings by name, each `{ id }` |
| `r2_buckets` | Bindings by name, each `{ name, jurisdiction? }` |
| `queue_producers` | Bindings by name, each `{ name }` |
| `services` | Bindings to Workers by name, each `{ service, entrypoint?, environment? }` |
| `vectorize_bindings` | Bindings by name, each `{ index_name }` |
| `analytics_engine_datasets` | Bindings by name, each `{ dataset }` |
| `mtls_certificates` | Bindings by name, each `{ certificate_id }` |

Notation doesn't manage browser and Constellation bindings, or the Web Analytics tag and token of the build.

Read the outputs with `.outputRef(...)`:

| Output | Description |
| :--- | :--- |
| `ProjectId` | The ID that Cloudflare gives the project |
| `Subdomain` | The project's hostname, such as `shop-site.pages.dev` |

### `PagesDomain`

`pages.PagesDomain` (`cloudflare/pages/PagesDomain`) derives `AccountId` from `CLOUDFLARE_ACCOUNT_ID` and accepts these config parameters:

| Parameter | Description |
| :--- | :--- |
| `ProjectName` | Required, immutable name of the Pages project |
| `DomainName` | Required, immutable hostname, such as `www.example.com` |
