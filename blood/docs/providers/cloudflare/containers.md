# Containers

Attach a Docker image to a [Durable Object](./durable-objects.md) so each object instance can start and call its own Linux container. Notation Deploy builds images for `linux/amd64`, pushes them to Cloudflare's registry pinned by digest, and rolls out application updates automatically.

Deploying Containers requires a Cloudflare **Workers Paid** plan with Containers enabled, `CLOUDFLARE_ACCOUNT_ID`, `CLOUDFLARE_API_TOKEN` with `Workers Scripts: Edit` and `Containers: Edit` (see [Cloudflare Overview](./overview.md)), and a running Docker daemon with Buildx.

## Attach a container to a Durable Object

Pair a `Dockerfile`, an object handler that manages startup and forwards traffic with `notation.cloudflare.container`, and an infrastructure declaration configuring sizing and placement:

::code-group

```blood [runtime/runner.blood]
namespace jobs.runtime

@derive(notation.cloudflare.Object)
pub fn runner(request: notation.Request) -> notation.Response
    needs { notation.cloudflare.Storage }
    fails { notation.cloudflare.container.Unavailable } {
    if !notation.cloudflare.container.running()? {
        let env: Map<str, str> = Map.new()
        env.insert("LOG_LEVEL", "info")
        notation.cloudflare.container.start(.{ env })?
    }
    notation.cloudflare.container.set_inactivity_timeout(60_000)?
    notation.cloudflare.container.fetch(8080, "http://job/run", request) catch {
        notation.cloudflare.container.Unavailable { .. } => notation.Response { status: 503 },
    }
}

@derive(notation.cloudflare.Worker)
pub fn api(job_id: str, request: notation.Request) -> notation.Response
    needs { notation.cloudflare.Env } fails { notation.cloudflare.BadBinding } {
    notation.cloudflare.object_fetch("JOBS", job_id, "https://jobs.local/", request)?
}
```

```blood [infra/runner.blood]
namespace jobs

pub fn infra() needs { notation.cloudflare.Infra } {
    let jobs = runtime.runner.object(
        id: "jobs",
        class_name: "Job",
        host: "jobs-api",
        container: .Some(.{
            image: .{ context: "../job" },
            max_instances: 8,
            instance_type: .Some(.Standard2),
            constraints: .Some(.{
                regions: [.WEUR, .EEUR],
                jurisdiction: .Some(.Eu),
            }),
        }),
    )
    let _ = runtime.api.worker(
        id: .Some("jobs-api"),
        compatibility_date: .{ year: 2026, month: 10, day: 12 },
        bindings: [("JOBS", .DurableObject(jobs))],
    )
}
```

```dockerfile [job/Dockerfile]
FROM node:22-alpine
WORKDIR /app
COPY server.mjs .
EXPOSE 8080
CMD ["node", "server.mjs"]
```

::

`context` and optional `dockerfile` paths resolve relative to the project root. Omit `dockerfile` to use `Dockerfile` inside `context`. Keep build contexts containing symlinks outside the Blood package directory.

For a JavaScript or TypeScript Durable Object class, pass the same `container` field to `notation.cloudflare.durable_object(id: "jobs", class_name: "Job", container: .Some(...))` and bind it on the hosting `notation.cloudflare.worker`.

## Forward requests and manage lifecycle

`notation.cloudflare.container.running()` returns `true` while a container is still starting up and before its listening port opens. The example above catches `notation.cloudflare.container.Unavailable` from `fetch` and answers HTTP 503 so callers can retry safe requests.

Call `set_inactivity_timeout(milliseconds)` to keep an idle container warm before Cloudflare stops it. Use `inspect()` to read the active image and labels, `signal(15)` to request shutdown, `monitor()` to wait for exit, and `destroy()` to terminate the process immediately.

The local simulator does not run Docker; calls to `notation.cloudflare.container` stop simulation with an error.

## Build hashing and registry push

Plan computes a deterministic image tag by hashing:

- Target platform (`linux/amd64`)
- Sorted `build_args`
- `Dockerfile` contents
- File contents, modes, directories, and symlink targets inside `context`

Hashing skips `.git` directories and includes files listed in `.dockerignore`. Remote `FROM` base image updates do not change the tag unless the Dockerfile or context changes. Never pass secrets in `build_args` or `environment_variables`; Docker records build arguments in image history and Deploy stores container environment variables in plain text in state.

During deploy, Deploy authenticates with short-lived registry credentials kept outside your Docker config, builds for `linux/amd64`, pushes to `registry.cloudflare.com`, and pins the application configuration to the pushed digest. Live drift checks also require `Containers: Edit` to obtain pull credentials. Removing a container image leaves the pushed image in Cloudflare's registry.

## Rolling updates and replacements

Changing `max_instances` or `constraints` updates the application in place. Changing the image, sizing, environment variables, or network settings triggers a rolling rollout replacing 25% of instances at a time.

Deploy waits until the rollout completes and fails after 10 minutes if the rollout is still running, reporting the reason from the unfinished step. Cloudflare keeps that rollout active until a subsequent deploy replaces it.

Changing `network.mode` requires replacing the application. Removing a `container` field from a Durable Object deletes its container application while leaving the Durable Object namespace intact.

## Recovering an interrupted application create

When a create loses its reply, Notation looks for an application with both the exact name and the Durable Object namespace of the declared class. If a conflict persists, check both in Cloudflare before removing an application. A similar name alone does not identify the instance.

## Reference

### `notation.cloudflare.Container`

Passed via `container: .Some(...)` on `ObjectOptions` or `DurableObjectOptions`:

| Field | Description |
| :--- | :--- |
| `image` | Required `notation.cloudflare.Image` build configuration |
| `max_instances` | Required maximum concurrent container instances |
| `instance_type` | Preset sizing enum value |
| `vcpu` | Custom vCPU count paired with `memory_mib` |
| `memory_mib` | Custom memory in MiB paired with `vcpu` |
| `disk_mb` | Custom disk size in MB, at least `512` |
| `environment_variables` | Optional plain-text `Vec<ContainerVariable>` |
| `network` | Optional `ContainerNetwork` mode and IP settings |
| `constraints` | Optional `ContainerConstraints` region and jurisdiction limits |

Choose either `instance_type` or both `vcpu` and `memory_mib`, never both. `vcpu` requires at least `1.0` for custom sizing; use `instance_type` for smaller containers. `disk_mb` is accepted only when both `vcpu` and `memory_mib` are set.

### `notation.cloudflare.Image`

| Field | Description |
| :--- | :--- |
| `context` | Build context directory relative to the project root |
| `dockerfile` | Optional Dockerfile path relative to the project root |
| `build_args` | Optional `Map<str, str>` passed as `--build-arg` |
| `repository` | Optional Cloudflare registry repository name |

`dockerfile` defaults to `Dockerfile` inside `context`. `repository` accepts up to 255 lowercase `[a-z0-9]` characters separated by `.`, `_`, `__`, `-`, or `/`.

### `InstanceType` presets

| Variant | Serialized value |
| :--- | :--- |
| `.Lite` | `"lite"` |
| `.Basic` | `"basic"` |
| `.Standard1` | `"standard-1"` |
| `.Standard2` | `"standard-2"` |
| `.Standard3` | `"standard-3"` |
| `.Standard4` | `"standard-4"` |
| `.Standard` | `"standard"` |
| `.Dev` | `"dev"` |

### `ContainerNetwork` and `ContainerConstraints`

| Field | Description |
| :--- | :--- |
| `network.mode` | `.Private` or `.Public`; immutable after creation |
| `network.assign_ipv4` | `.None` or `.Predefined` |
| `network.assign_ipv6` | `.None` or `.Predefined` |
| `constraints.regions` | List of `.ENAM`, `.WNAM`, `.EEUR`, `.WEUR`, `.APAC`, `.SAM`, `.ME`, `.OC`, or `.AFR` |
| `constraints.jurisdiction` | Optional `.Eu`, `.Us`, or `.Fedramp` |

Setting `assign_ipv4` or `assign_ipv6` to `.Predefined` implies `.Public` network mode. When `jurisdiction` is set, every region in `constraints.regions` must belong to it: `.EEUR` and `.WEUR` for `.Eu`, and `.ENAM` and `.WNAM` for `.Us` and `.Fedramp`.

### `notation.cloudflare.container` runtime functions

All functions require `notation.cloudflare.Storage` and fail with `notation.cloudflare.container.Unavailable`:

| Function | Description |
| :--- | :--- |
| `running()` | Returns `true` when running or still starting |
| `start(options)` | Starts the container using `Start` options |
| `set_inactivity_timeout(ms)` | Sets idle shutdown timeout in milliseconds |
| `fetch(port, url, request)` | Sends an HTTP request to `port` on the container |
| `inspect()` | Returns `Option<Info>` with `image` and `labels` |
| `signal(number)` | Sends a POSIX signal to the container process |
| `monitor()` | Waits for the current container process to exit |
| `destroy()` | Stops the container immediately |

`Start` accepts optional `enable_internet`, `env`, `entrypoint`, and `labels` fields. Keep container environment variables and responses out of error bodies and logs.
