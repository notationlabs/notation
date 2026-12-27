# Artifacts

An Artifacts namespace groups Git repositories and sets where Cloudflare stores and processes their data. Each repository's remote URL includes the namespace. The API token needs **Artifacts Edit**, also shown as **Artifacts Write**.

## Declare a namespace

```blood [infra/repositories.blood]
let source = cloudflare.artifacts_namespace(
    id: "artifacts:source",
    name: "shop--dev--source",
    jurisdiction: .Eu,
)
```

`source.name()` is an [output](../../core/outputs-and-contributions.md) for the namespace name. The resource type is `cloudflare/artifacts/ArtifactsNamespace`.

Pick a name unique in the account, ignoring case. Use 2 to 63 letters, digits, dots, underscores or hyphens. Start with a letter or digit and avoid consecutive dots and a final hyphen.

`jurisdiction` accepts `.Unrestricted`, `.Eu`, `.Us` or `.Fedramp`. It defaults to `.Unrestricted`. Deploy the namespace before creating repositories in it. A repository created first can cause Cloudflare to create an unrestricted namespace and the name will already be taken.

## Declare a repository

```blood [infra/repositories.blood]
let remote = source.repository(
    id: "repo:stock",
    name: "stock",
    description: .Some("Stock for the shop"),
    default_branch: .Some("production"),
)
```

The declaration returns the `Remote` output of `cloudflare/artifacts/ArtifactsRepository`. It holds the HTTPS URL for Git. You can pass it to a Worker or Lambda. Notation creates the namespace before the repository, even when you deploy both together.

A new repository has no commits or branches. Push the branch you want Git to check out on a clone. The default is `main`. In this example, push `production`.

| Option | Allowed values |
| --- | --- |
| `name` | 1 to 256 letters, digits, dots, underscores or hyphens. Begin with a letter or digit and avoid consecutive dots. The name must be unique within the namespace, ignoring case. |
| `description` | Up to 1,024 characters |
| `default_branch` | A valid branch name, up to 256 characters. Use the same characters as a repository name, plus slashes. |
| `read_only` | Defaults to false. Cloudflare can still accept pushes with a write token. Give readers tokens with read scope. |

## Change or delete a repository

**Replacing or deleting a repository loses its commits, branches and tags.** Cloudflare requires replacement even to change a description. To keep the history, declare another repository with a new ID and name and push the commits to it first.

To review a replacement, name the repository in both flags.

```sh [Terminal]
notation plan --live --replace repo:stock --override-loss-protection repo:stock
```

If you replace its namespace, also pass both flags for the namespace in the same command. Deploy waits for Cloudflare to release a deleted repository's name before creating it again.

Removing the repository from the app and deploying, or destroying the stage, deletes the repository directly. Replacement protection does not cover those operations. Plan detects a missing repository but skips remote changes to the description, default branch and read-only flag. If the repository disappears, deploy creates an empty one.

## Change or delete a namespace

The name and jurisdiction are fixed at creation. To keep the repositories, leave this namespace in place and declare a second one with a different ID and name.

**Cloudflare deletes only empty namespaces.** Notation deletes the repositories it manages first. Repositories created outside Notation still block deletion. If the namespace is empty and you intend to replace it, review the replacement and the command printed by [plan](../../cli/plan.md).

```sh [Terminal]
notation plan --live --replace artifacts:source --override-loss-protection artifacts:source
```

The override cannot move the namespace to another account. Removing the declaration or destroying the stage requests deletion directly.

Plan detects a missing namespace. It compares only the key when reading an existing one, so it cannot detect a namespace recreated outside Notation in another jurisdiction.
