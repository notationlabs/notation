# Pages

Cloudflare Pages hosts static sites, and can run server code with Pages Functions. Notation manages a Pages project, which has the build settings, variables and bindings of a site. It doesn't upload the site. Upload it with [Wrangler](https://developers.cloudflare.com/workers/wrangler/), or let Cloudflare build it from a Git repository.

Deploying a project requires `CLOUDFLARE_ACCOUNT_ID` and a `CLOUDFLARE_API_TOKEN` with the **Pages Write** permission on the account (see [Cloudflare Overview](./overview.md)). Cloudflare can refuse a new project during the first 48 hours that an account uses Pages.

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

**State keeps the value of a secret that you pass as a string.** To keep the value out of state, pass a credential of another resource, such as `token.credentials.Value` of an [`AccountToken`](./secrets.md). Plans hide the value of every variable.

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

## Reference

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
