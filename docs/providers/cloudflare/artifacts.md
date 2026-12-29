# Artifacts

Artifacts is Cloudflare's storage for Git repositories. A namespace groups repositories, and sets where Cloudflare stores and processes their data. Notation creates and deletes namespaces, and repositories that don't have commits yet. You push to the repositories with Git.

Deploying either resource requires `CLOUDFLARE_ACCOUNT_ID` and a `CLOUDFLARE_API_TOKEN` with the **Artifacts: Edit** permission, which the API token settings can show as **Artifacts Write** (see [Cloudflare Overview](./overview.md)).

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

## Create repositories from a Worker

A Worker can create repositories itself, such as one for each agent. Return the namespace from `bindings()`. Deploy then creates the namespace before the Worker, and `env.AGENTS` has the type `Artifacts`:

```ts [runtime/agents.ts]
import { $worker, type WorkerHandler } from "@notation/cloudflare/workers";
import { agents } from "../infra/repositories";

export const agentsWorker = $worker({
  id: "agents",
  compatibilityDate: "2026-10-12",
  bindings: () => ({ AGENTS: agents }),
});

export default {
  async fetch(_request, env) {
    const { repos } = await env.AGENTS.list();
    return Response.json(repos.map((repo) => repo.name));
  },
} satisfies WorkerHandler<typeof agentsWorker>;
```

`env.AGENTS.create(name)` creates a repository. Notation doesn't manage repositories that a Worker creates. A program outside Cloudflare can use [Cloudflare's REST API](https://developers.cloudflare.com/artifacts/).

## Declare a repository

Declare a repository that belongs to your app with `artifacts.ArtifactsRepository`, and pass it the namespace:

```ts [infra/repositories.ts]
export const prompts = new artifacts.ArtifactsRepository("repository:prompts", {
  config: {
    RepositoryName: "prompts",
    Description: "Prompts that every agent starts from",
  },
  dependencies: { namespace: agents },
});
```

Deploy creates the repository without commits. It fails when the namespace already has a repository with the name, and ignores case when it compares names, as Cloudflare does.

The `Remote` output is the repository's Git URL, `https://<account ID>.artifacts.cloudflare.net/git/<namespace>/<repository>.git`. A Git client needs that URL and a repository token. Notation doesn't create tokens, so create one through [Cloudflare's REST API](https://developers.cloudflare.com/artifacts/). Then push the first commit to the repository's default branch, which is `main` unless you set `DefaultBranch`:

```sh [Terminal]
git -c http.extraHeader="Authorization: Bearer $ARTIFACTS_TOKEN" push "$REMOTE" main
```

`ReadOnly: true` only marks a repository as read-only. Cloudflare still accepts a push with a token that has the `write` scope. To prevent pushes, give a client a token with the `read` scope.

Notation can't fork a repository or import one from another Git host.

## Jurisdictions

`Jurisdiction` is `"unrestricted"`, `"us"`, `"eu"` or `"fedramp"`. The default is `"unrestricted"`.

If a program creates repositories in the namespace, deploy the namespace first. When a repository is created in a namespace that doesn't exist, Cloudflare creates the namespace too, and makes it unrestricted. Deploy then fails, because the name is taken.

## Change a namespace

Cloudflare can't change a namespace after it is created. To apply a change, Notation has to delete the namespace and create it again. `notation plan` and `notation deploy` therefore fail when `Namespace` or `Jurisdiction` changes. To keep the repositories, leave the namespace as it is, and declare another one with a new ID and name.

If you don't need the repositories, first delete those that Notation doesn't manage. Then plan the replace:

```sh [Terminal]
@pm.run("notation", "plan --replace namespace:agents --override-loss-protection namespace:agents")
```

The plan ends with the [`notation deploy`](../../cli/deploy.md) command that replaces the namespace. When your code declares repositories in the namespace, pass `--replace` and `--override-loss-protection` for each of them too. Deploy then deletes them with their content, and creates them again without commits.

A change to `CLOUDFLARE_ACCOUNT_ID` always fails. Set it back, or deploy to another stage.

## Change a repository

Cloudflare can't change a repository either, not even its description. `notation plan` and `notation deploy` therefore fail when a parameter of `ArtifactsRepository` changes. To keep the commits, leave the repository as it is, declare another one with a new ID and `RepositoryName`, and push the commits to it.

If you don't need the commits, replace the repository in the same way as a namespace:

```sh [Terminal]
@pm.run("notation", "plan --replace repository:prompts --override-loss-protection repository:prompts")
```

Cloudflare releases the name of a deleted repository after some seconds, so deploy waits before it creates the repository again.

## Delete a namespace or a repository

Deploy deletes a resource that you remove from your code, and `notation destroy` deletes every resource of the stage.

- **A repository** is deleted with its commits, branches and tags. The two flags protect it only from a replace, so check the plan before you remove one.
- **A namespace** is deleted only when it is empty, because Cloudflare refuses otherwise. Deploy and destroy delete the repositories in your code first. They fail when the namespace has other repositories. Delete those, and run the command again.

## Reference

### `ArtifactsNamespace`

`artifacts.ArtifactsNamespace` (`cloudflare/artifacts/ArtifactsNamespace`) derives `AccountId` from `CLOUDFLARE_ACCOUNT_ID` and accepts these config parameters, both immutable:

| Parameter | Description |
| :--- | :--- |
| `Namespace` | Required name, unique in the account ignoring case. 2 to 63 letters, digits, `.`, `_` and `-`. It starts with a letter or a digit, doesn't end with `-`, and has no `..`. It is part of the Git remote URL of each repository |
| `Jurisdiction` | Optional. `"unrestricted"`, `"us"`, `"eu"` or `"fedramp"` |

`notation plan` finds a namespace that was deleted outside Notation, and the next deploy creates it again. It doesn't compare the jurisdiction with Cloudflare, so it doesn't notice a namespace that was deleted and created again in another jurisdiction. This also happens when a program creates a repository after the namespace was deleted.

### `ArtifactsRepository`

`artifacts.ArtifactsRepository` (`cloudflare/artifacts/ArtifactsRepository`) derives `AccountId` and `Namespace` from its `namespace` dependency, an `ArtifactsNamespace`. It accepts these config parameters, all immutable:

| Parameter | Description |
| :--- | :--- |
| `RepositoryName` | Required name, unique in the namespace ignoring case. 1 to 256 letters, digits, `.`, `_` and `-`. It starts with a letter or a digit, and has no `..` |
| `Description` | Optional description of at most 1,024 characters. It can't have an unpaired surrogate, such as half of an emoji |
| `DefaultBranch` | Optional branch that Git checks out when it clones the repository. The default is `"main"`. 1 to 256 letters, digits, `.`, `_`, `-` and `/`, in a form that Git accepts as a branch name |
| `ReadOnly` | Optional mark that the repository is read-only. The default is `false` |

Its output `Remote` is the HTTPS URL for Git clients.

`notation plan` finds a repository that was deleted outside Notation, and the next deploy creates it again without commits. Plan doesn't compare the description, the default branch and the read-only mark with Cloudflare, so it doesn't notice a repository that was deleted and created again with other settings.
