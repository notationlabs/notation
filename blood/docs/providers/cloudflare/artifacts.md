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

`source` is an [output](../../core/outputs-and-contributions.md) for the namespace name. The resource type is `cloudflare/artifacts/ArtifactsNamespace`.

Pick a name unique in the account, ignoring case. Use 2 to 63 letters, digits, dots, underscores or hyphens. Start with a letter or digit and avoid consecutive dots and a final hyphen.

`jurisdiction` accepts `.Unrestricted`, `.Eu`, `.Us` or `.Fedramp`. It defaults to `.Unrestricted`. Deploy the namespace before creating repositories in it. A repository created first can cause Cloudflare to create an unrestricted namespace and the name will already be taken.

## Change or delete a namespace

The name and jurisdiction are fixed at creation. To keep the repositories, leave this namespace in place and declare a second one with a different ID and name.

**Cloudflare deletes only empty namespaces.** If the namespace is empty and you intend to replace it, review the replacement and the command printed by [plan](../../cli/plan.md).

```sh [Terminal]
notation plan --live --replace artifacts:source --override-loss-protection artifacts:source
```

The override cannot move the namespace to another account. Removing the declaration or destroying the stage requests deletion directly.

Plan detects a missing namespace. It compares only the key when reading an existing one, so it cannot detect a namespace recreated outside Notation in another jurisdiction.
