# Artifacts

Artifacts is Cloudflare's storage for Git repositories. A namespace groups repositories and sets where Cloudflare stores and processes their data. Notation Deploy creates and deletes namespaces and empty repositories, while you push commits with Git.

Deploying either resource requires `CLOUDFLARE_ACCOUNT_ID` and a `CLOUDFLARE_API_TOKEN` with the **Artifacts: Edit** permission, which the API token settings can show as **Artifacts Write** (see [Cloudflare Overview](./overview.md)).

## Declare a namespace

Declare a namespace with `notation.cloudflare.artifacts_namespace` inside an infrastructure function that `needs { notation.cloudflare.Infra }`:

```blood [infra/repositories.blood]
pub fn declare_repositories() needs { notation.cloudflare.Infra } {
    let prefix = "${notation.Infra.app()}--${notation.Infra.stage()}"
    let agents = notation.cloudflare.artifacts_namespace(
        id: "namespace:agents",
        name: "$prefix--agents",
        jurisdiction: .Eu,
    )
}
```

Include the app and stage in `name`, because Deploy fails when the account already has a namespace with that name. Cloudflare ignores case when comparing names, so `Agents` and `agents` cannot both exist.

Call `agents.name()` to pass the namespace name as an [output](../../core/outputs-and-contributions.md) to other resources.

## Bind a namespace to a Worker

Pass the namespace handle to `.Artifacts` in the [Worker bindings](./workers.md#shared-bindings).

```blood [infra/repositories.blood]
worker.add_bindings([("AGENTS", .Artifacts(agents))])
```

Deploy reads the namespace name from the `Namespace` output. A Blood handler that needs `notation.cloudflare.Env` can list the repositories. The call fails with `notation.cloudflare.BadBinding` if it cannot decode the result.

```blood [runtime/repositories.blood]
let page = notation.cloudflare.rpc<std.json.Value>("AGENTS", "list")?
```

In a JavaScript Worker, call `env.AGENTS.list()` to list repositories or `env.AGENTS.create(name)` to create one. You manage repositories created this way yourself.

## Declare a repository

Call `repository` on the namespace handle to declare an empty repository and capture its Git remote URL, then push your first commit with a repository token:

::code-group

```blood [infra/repositories.blood]
pub fn declare_repositories() needs { notation.cloudflare.Infra } {
    let prefix = "${notation.Infra.app()}--${notation.Infra.stage()}"
    let agents = notation.cloudflare.artifacts_namespace(
        id: "namespace:agents",
        name: "$prefix--agents",
        jurisdiction: .Eu,
    )
    let prompts_remote = agents.repository(
        id: "repository:prompts",
        name: "prompts",
        description: .Some("Prompts that every agent starts from"),
        default_branch: .Some("main"),
    )
}
```

```sh [Terminal]
git -c http.extraHeader="Authorization: Bearer $ARTIFACTS_TOKEN" push "$REMOTE" main
```

::

Deploy creates the namespace before the repository, even when both appear in the same deployment. Deploy fails when the namespace already has a repository with the same name, ignoring case.

The returned output holds the repository's `Remote` HTTPS URL, `https://<account ID>.artifacts.cloudflare.net/git/<namespace>/<repository>.git`. Deploy does not create Git tokens, so create one through [Cloudflare's REST API](https://developers.cloudflare.com/artifacts/) and push the initial commit to `default_branch`.

Setting `read_only: .Some(true)` only marks the repository as read-only. Cloudflare still accepts pushes from a token with the `write` scope, so give read-only clients a token with the `read` scope. Deploy cannot fork a repository or import one from another Git host.

## Jurisdictions

`jurisdiction` accepts `.Unrestricted`, `.Us`, `.Eu`, or `.Fedramp` and defaults to `.Unrestricted`.

When a program creates repositories dynamically in a namespace, deploy the namespace first. If a repository is created in a namespace that does not exist yet, Cloudflare creates the namespace automatically as unrestricted, causing the later namespace deploy to fail because the name is taken.

## Change a namespace

Cloudflare cannot change a namespace after creation. Changing `name` or `jurisdiction` requires deleting and recreating the namespace, so `notation plan --live` and `notation deploy --live` fail to protect stored repositories.

To keep existing repositories, leave the namespace in place and declare a second one with a new `id` and `name`. If you do not need the repositories, delete any unmanaged repositories in Cloudflare first, then plan the replacement:

```sh [Terminal]
notation plan --live --replace namespace:agents --override-loss-protection namespace:agents
```

When your code also declares repositories in the namespace, pass `--replace` and `--override-loss-protection` for each repository too. The [plan](../../cli/plan.md) output prints the [`notation deploy`](../../cli/deploy.md) command for the recorded instance. Deploy deletes the repositories and their content, then recreates them empty.

Changing `CLOUDFLARE_ACCOUNT_ID` always fails. Restore the account ID or deploy to another stage.

## Change a repository

Cloudflare cannot update a repository in place, not even its description. Changing any option on a repository fails during plan and deploy.

To keep existing commits, declare another repository with a new `id` and `name` and push the commits to it. If you do not need the history, replace the repository in place:

```sh [Terminal]
notation plan --live --replace repository:prompts --override-loss-protection repository:prompts
```

Cloudflare holds a deleted repository's name briefly before releasing it. Deploy waits and retries before creating the replacement repository.

## Delete a namespace or repository

Removing a declaration and deploying, or running `notation destroy --live`, deletes the resource directly. Replacement protection does not apply to deletions, so inspect the plan before removing a declaration.

- **Repository** – Deleting a repository removes all of its commits, branches, and tags.
- **Namespace** – Cloudflare deletes only an empty namespace. Deploy and destroy delete managed repositories first, but fail if unmanaged repositories remain in the namespace.

## Reference

### ArtifactsNamespace

`notation.cloudflare.artifacts_namespace(options: ArtifactsOptions) -> ArtifactsNamespace` declares `cloudflare/artifacts/ArtifactsNamespace`. It derives `AccountId` from `CLOUDFLARE_ACCOUNT_ID` and returns a handle with `ns.name()` exposing the `Namespace` output.

| Option | Description |
| :--- | :--- |
| `id` | Required resource ID in state, 1 to 64 bytes |
| `name` | Required immutable namespace name, unique in the account ignoring case |
| `jurisdiction` | Optional immutable `ArtifactsJurisdiction` controlling data residency |

`name` accepts 2 to 63 ASCII letters, digits, `.`, `_`, and `-`. It must start with a letter or digit, cannot end with `-`, and cannot contain `..`. `jurisdiction` defaults to `.Unrestricted`.

`notation plan --live` detects a namespace deleted outside Notation and schedules recreation. Plan checks only the namespace key, so it does not detect a namespace recreated outside Notation in a different jurisdiction.

### ArtifactsJurisdiction

`notation.cloudflare.ArtifactsJurisdiction` selects where Cloudflare stores and processes repository data:

| Variant | Description |
| :--- | :--- |
| `.Unrestricted` | Default global storage and processing |
| `.Us` | United States residency |
| `.Eu` | European Union residency |
| `.Fedramp` | FedRAMP residency |

### ArtifactsRepository

`ArtifactsNamespace.repository(options: RepositoryOptions) -> notation.Output` declares `cloudflare/artifacts/ArtifactsRepository`. It derives `AccountId` and `Namespace` from the parent namespace and returns the `Remote` HTTPS Git URL output.

| Option | Description |
| :--- | :--- |
| `id` | Required resource ID in state, 1 to 64 bytes |
| `name` | Required immutable repository name, unique in the namespace ignoring case |
| `description` | Optional immutable description of up to 1,024 characters |
| `default_branch` | Optional immutable branch checked out on clone |
| `read_only` | Optional immutable read-only marker |

`name` accepts 1 to 256 ASCII letters, digits, `.`, `_`, and `-`, starting with a letter or digit, with no `..`. `default_branch` defaults to `"main"` on Cloudflare and accepts 1 to 256 characters matching repository rules plus `/`, cannot be `"HEAD"`, cannot end with `.`, and cannot contain empty, dot-prefixed, or `.lock`-suffixed path segments. `read_only` defaults to `false` on Cloudflare.

`notation plan --live` detects a missing repository and recreates it empty. Plan does not compare `description`, `default_branch`, or `read_only` with Cloudflare.

### Permissions

| Resource | Permission |
| :--- | :--- |
| `ArtifactsNamespace` | Artifacts: Edit |
| `ArtifactsRepository` | Artifacts: Edit |

API token settings can display **Artifacts: Edit** as **Artifacts Write**.
