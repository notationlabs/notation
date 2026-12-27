# sim

Run Blood handlers before you deploy. The simulator reads the app's declarations to find routes, queue subscriptions, event rules and Worker bindings. Each trace shows which functions ran and what they did.

## Send an HTTP request

From `blood/examples/shop` try a query, an order and a visit.

```sh [Terminal]
sim GET '/prices/tea?quantity=2'
sim POST /orders '{"id":"1","item":"tea"}'
sim POST views-record '{"page":"/"}'
sim GET 'views-count?page=/'
```

A path starting with `/` goes to an API. A Worker request starts with the Worker's ID. Add `--api shop` to disambiguate a route when several APIs have the same path. Use `-H 'X-Tenant: acme'` for a header or `--base64` for an encoded body.

Try `sim ship '{"id":"1","item":"piano"}'` to call the consumer directly. To see retries and the dead-letter queue, send the same order through `POST /orders`. Retries happen immediately and the simulator limits the number of deliveries.

## Try a protected route

In `blood/examples/orders`, give the handler an invented identity.

```sh [Terminal]
sim GET /profile --claims '{"sub":"ann","cognito:groups":["members"]}'
```

The simulator tests route and claim handling. It cannot verify a signature or contact an identity provider. An Authorization header alone supplies no identity. See [API Gateway](../providers/aws/api-gateway.md) for issuer, audience, scope and time checks.

## Publish an event

The orders app includes a rule on the default bus and a scheduled digest.

```sh [Terminal]
sim event default '{"source":"aws.s3","detail-type":"Object Created","detail":{"object":{"key":"invoice.pdf"}}}'
sim tick digest 2030-12-24T09:00:00Z
```

`event` matches enabled rules and runs their targets. `tick` sends one scheduled event without waiting for the clock. The simulator omits AWS's asynchronous delivery retries.

## Call a Worker or an object

The simulator follows a service binding into another Blood handler with that handler's bindings. A nested call sees preceding writes. A chain stops at 16 nested calls or 100 binding calls to handlers in one request.

For the [Worker RPC](../providers/cloudflare/workers.md) and [object](../providers/cloudflare/durable-objects.md) examples, use the declared IDs and a JSON array of arguments.

```sh [Terminal]
sim rpc:service:add '[20,22]'
sim GET object:visits:alice/
sim rpc:object:visits:alice:seen '[]'
sim tail:logger '[{"outcome":"ok","logs":[],"exceptions":[]}]'
```

The object name goes after the namespace ID. Fetch and RPC handlers of a named object share the object's keys. A tail call takes a batch of events you supply.

## Know what is local

KV values and object keys live in `.notation/sim.json`. The first run seeds the store with literal KV entries from the app. Later runs keep writes and deletions.

Use workerd to test compiled WebAssembly, JavaScript handlers, automatic trace delivery, R2, SQL and secrets. The simulator stops on a binding operation it cannot run. It does not simulate access to a deployed account.
