# Containers

Attach a Docker build to a [Durable Object](./durable-objects.md). Each object can start its own container. A request to the same object can use the running process again.

You need Containers enabled on the Cloudflare account, a deploy token with **Workers Scripts Edit** and **Containers Edit**, and a running Docker daemon with Buildx.

## Declare the image

This configuration allows up to eight instances, in Western or Eastern Europe. The build context is a sibling of the app directory.

```blood [infra/jobs.blood]
let jobs = cloudflare.durable_object(
    id: "jobs", class_name: "Job",
    container: .Some(.{
        image: .{ context: "../job" },
        max_instances: 8,
        instance_type: .Some(.Standard2),
        constraints: .Some(.{ regions: [.WEUR, .EEUR], jurisdiction: .Some(.Eu) }),
    }),
)
```

Bind `jobs` on the [Worker](./workers.md) that exports the JavaScript class `Job`. For a Blood class use `job.object(id: "jobs", class_name: "Job", host: "jobs-api", container: …)` with the same configuration. Set the hosting Worker's ID to `jobs-api`.

The context and optional `dockerfile` path are relative to the project root. If you omit `dockerfile`, Docker uses the one in the context. Keep a context that contains symlinks outside the Blood package.

## Forward a request

```blood [runtime/jobs.blood]
@derive(cloudflare.Object)
pub fn job(request: notation.Request) -> notation.Response
    needs { cloudflare.Storage }
    fails { cloudflare.container.Unavailable } {
    if !cloudflare.container.running()? {
        cloudflare.container.start()?
    }
    cloudflare.container.set_inactivity_timeout(60000)?
    cloudflare.container.fetch(8080, "http://job/run", request) catch {
        cloudflare.container.Unavailable { .. } => notation.Response { status: 503 },
    }
}
```

[`running()`](https://developers.cloudflare.com/containers/api/durable-object-container/) includes startup. The process may still be opening port 8080. This handler answers 503 when the port is unavailable. A caller can retry a safe request. The timeout keeps the container available for a minute of inactivity.

Use `inspect()` to read the image and labels, `signal(15)` to request shutdown, `monitor()` to wait for exit and `destroy()` to stop the process immediately. The local simulator does not run Docker.

## Build and update

Plan hashes the paths, permissions, contents, link targets, Dockerfile and `build_args`. It skips `.git` and includes paths listed in `.dockerignore` in this comparison. Keep credentials out of build arguments and `environment_variables`.

Deploy builds for `linux/amd64`, pushes to the account's Cloudflare registry and pins the application to the registry digest. Checking drift needs Containers Edit to obtain pull credentials. Removing the image resource leaves the image in the registry.

A new configuration rolls out to a quarter of the instances at a time. A change to `max_instances` or `constraints` alone updates the application in place. Changing the network mode requires replacement.
