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

The manifest also lists each function with the services that it needs. The infra program doesn't contain the functions, so a program that runs them is written from this list:

```text
infra program              declares checkout, and the queue Orders
program for a function     provides Orders, and calls checkout.handle
```

`sim` writes a program with the `Sim` layer of each service. A build for the cloud would write the same program with the real layers.

The **plan** has a decision for each resource, such as `create` or `replace`.

The **engine** makes the changes. It is a Blood service, so the durable engine can replace the fake one without a change to the CLI:

```blood
pub service Engine {
    fn deployed(app: str, stage: str) -> notation.Manifest
    fn deploy(plan: Plan, wanted: notation.Manifest) fails { EngineError }
    fn destroy(app: str, stage: str, resources: Vec<notation.Resource>) fails { EngineError }
}
```

## Not built yet

- The engine.
- Builds for Lambda and Workers, and the layers that call SQS and KV. So the code, the handler and the runtime have no params in the plan.
- Functions with a `fails` row. The derive refuses them.
