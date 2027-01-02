# How it works

The infra program and the CLI are separate programs, and they exchange JSON:

```text
            stage
  CLI  ───────────────▶  infra program
       ◀───────────────
           manifest

       plan = compare(manifest, what is deployed)

            plan
  CLI  ───────────────▶  engine
```

The **manifest** lists every resource with its type, ID, params and dependencies. A param can refer to a value that exists only after a deploy, such as a queue's ARN:

```json
{ "$output": { "resource": "sqs-queue:orders", "name": "QueueArn" } }
```

Use `notation.output("sqs-queue:orders", "QueueArn")` for the ARN that this deploy will leave in place. The queue comes before its reader. A resource can also use its own generated name, such as a Worker's `ScriptName`.

Use `notation.state_output("sqs-queue:orders", "QueueArn")` in a contribution for the ARN at the start of the deploy. Its reader can run before the queue. On the first deploy the field is absent. During a replacement it keeps the old ARN. Only outputs that stay fixed between replacements can be read this way.

Some values have a type that only the app knows. For example, a [KV document](/docs/stores) can get its fields from several modules. The manifest names the params to check. Once the engine has merged the fields and resolved their outputs, it sends the complete value to the program on stdin. The app tries to decode it and reports any mismatch. Both engines use that same check.

The manifest also lists each function with the services that it needs. The infra program doesn't contain the functions, so a program that runs them is written from this list:

```text
infra program              declares checkout, and the queue Orders
program for a function     provides Orders, and calls checkout.handle
```

The programs differ only in the layers that they provide:

| Command | Program | Layer of `Orders` |
|---|---|---|
| `sim` | All the functions, on your computer | `Orders.Sim`, which keeps messages in memory |
| `notation deploy --live` | A Linux program for each function | `Orders.Live`, which sends to SQS |

This is the program that runs `checkout` on Lambda:

```blood
pub fn main() needs {
    std.sys.Env, std.sys.Net, std.sys.Stdio, std.sys.Process, std.sys.Clock
} {
    provide { aws.Events.Lambda, aws.Client.Curl(aws.settings()), shop.Orders.Live } {
        while aws.Events.next() is .Some(request) {
            aws.Events.reply(shop.runtime.checkout.handle(request))
        }
    }
}
```

`aws.Events.next` waits for an event from Lambda, and turns it into requests. A batch of ten messages becomes ten requests.

## Workers

For each Worker, the CLI builds a [WebAssembly module](https://developers.cloudflare.com/workers/runtime-apis/webassembly/) and a JavaScript module that imports it. The JavaScript handler makes a fresh instance for each request. It passes the URL, headers and body to Blood, then turns the reply into a Web `Response`. Binary bodies travel as base64.

The shop's `ViewCounts.Live` calls the Worker's `view_counts` binding. The JavaScript handler waits for each KV operation before resuming the Blood function. A failed read ends the request. Only a missing key gives `.None`.

## Deploying

The **plan** has a decision for each resource, such as `create` or `replace`. Deploy can start a resource as soon as its dependencies are ready. It checks both the code and the state. For example, when a route changes to use a different integration, deploy points the route at its new target before replacing the old integration.

Before creating a resource, the CLI records its key fields. If the process stops, either engine can use the key or the provider's `find` operation to look for the resource. If it exists, deploy compares the settings it can read with the app and applies the changes. Cloudflare queues and KV namespaces can recover by name only during the create call that checked the name was free. A later deploy refuses to take over either resource by name.

Two Workers can bind each other. Deploy creates the first Worker without the binding, creates the second with the name of the first, then adds the binding to the first. Plan marks that first Worker as a `placeholder` and lists its peers in `cycle`. An existing Worker keeps its bindings until its peers are ready.

The field left out of a placeholder must be optional and updatable. Its peers can use the Worker's name, which survives the update. If a peer needs an output that the update could change, plan refuses the cycle.

`deploy` uses these services:

| Service | What it does | Layers |
|---|---|---|
| `FrontEnd` | Says what the app declares, and builds its functions | `Blood` and `TypeScript` |
| `Cloud` | Creates, reads, updates and deletes a resource | `Live`, `Providers` for the app’s TypeScript classes and `Fake` for local previews |
| `Credentials` | Holds one-time values for the current deployment | `Session` |
| `State` | Records what is deployed, and stops two deploys from running at once | `Sqlite`, `Shared`, and `File` for the fake cloud |
| `aws.Client`, `cloudflare.Client` | Send signed calls | `Curl` |

`Cloud.Providers` sends operations for additional resource types to the TypeScript process that evaluated the app. The Blood engine schedules the work and writes the records. The provider can ask it to wait for an operation to finish before reading the result.

`Cloud.Fake` replaces only the calls. The planner, the order, the state and the recovery are the same code in both.

For SQLite, both engines use the same lease. It lasts 60 seconds. Blood renews it every 15 seconds, even during a Docker build or a rollout. A write checks ownership inside the transaction. If the process stops, another deploy can take the lock after the lease expires.

With [shared state](/docs/config), `State.Shared` sends reads and writes to the TypeScript client over pipes. That client uses the same WebSocket, store schemas and lease as a TypeScript deploy. It checks the record's version before changing it and releases the lock when the pipe closes.
