# Artifacts

Artifacts is Cloudflare's storage for Git repositories. A namespace groups repositories, and sets where Cloudflare stores and processes their data. Notation creates and deletes the namespace. Your code creates the repositories in it.

Deploying a namespace requires `CLOUDFLARE_ACCOUNT_ID` and a `CLOUDFLARE_API_TOKEN` with the **Artifacts: Edit** permission, which the API token settings can show as **Artifacts Write** (see [Cloudflare Overview](./overview.md)).

## Declare a namespace

Declare a namespace with `artifacts.ArtifactsNamespace` from `@notation/cloudflare/resources`:

```ts [infra/repositories.ts]
import { deployment } from "@notation/core";
import { artifacts } from "@notation/cloudflare/resources";

const { app, stage } = deployment();

export const agents = new artifacts.ArtifactsNamespace("namespace:agents", {
  config: {
    Namespace: `${app}--${stage}--agents`,
    Jurisdiction: "eu",
  },
});
```

Put the app and stage in `Namespace`, because deploy fails when the account already has a namespace with the name. Cloudflare ignores case when it compares names, so `Agents` and `agents` can't both exist.

`$worker` can't bind an Artifacts namespace yet. Create repositories through [Cloudflare's REST API](https://developers.cloudflare.com/artifacts/).

## Jurisdictions

`Jurisdiction` is `"unrestricted"`, `"us"`, `"eu"` or `"fedramp"`. The default is `"unrestricted"`.

Deploy the namespace before your code creates repositories in it. When a repository is created in a namespace that doesn't exist, Cloudflare creates the namespace too, and makes it unrestricted. Deploy then fails, because the name is taken.

## Change a namespace

Cloudflare can't change a namespace after it is created. To apply a change, Notation has to delete the namespace and create it again. `notation plan` and `notation deploy` therefore fail when `Namespace` or `Jurisdiction` changes. To keep the repositories, leave the namespace as it is, and declare another one with a new ID and name.

If you don't need the repositories, delete them, and then replace the namespace. Plan the replace first:

```sh [Terminal]
@pm.run("notation", "plan --replace namespace:agents --override-loss-protection namespace:agents")
```

The plan ends with the [`notation deploy`](../../cli/deploy.md) command that replaces the namespace.

A change to `CLOUDFLARE_ACCOUNT_ID` always fails. Set it back, or deploy to another stage.

## Delete a namespace

Deploy deletes a namespace that you remove from your code, and `notation destroy` deletes every namespace of the stage. Cloudflare deletes only an empty namespace, so both fail while the namespace has repositories. Delete the repositories, and run the command again.

## Reference

### `ArtifactsNamespace`

`artifacts.ArtifactsNamespace` (`cloudflare/artifacts/ArtifactsNamespace`) derives `AccountId` from `CLOUDFLARE_ACCOUNT_ID` and accepts these config parameters, both immutable:

| Parameter | Description |
| :--- | :--- |
| `Namespace` | Required name, unique in the account ignoring case. 2 to 63 letters, digits, `.`, `_` and `-`. It starts with a letter or a digit, doesn't end with `-`, and has no `..`. It is part of the Git remote URL of each repository |
| `Jurisdiction` | Optional. `"unrestricted"`, `"us"`, `"eu"` or `"fedramp"` |

`notation plan` finds a namespace that was deleted outside Notation, and the next deploy creates it again. It doesn't compare the jurisdiction with Cloudflare, so it doesn't notice a namespace that was deleted and created again in another jurisdiction. This also happens when your code creates a repository after the namespace was deleted.
